import { describe, expect, it } from "vitest";
import { GET as getAgentRoute, PATCH as patchAgentRoute } from "@/app/api/workspaces/[workspaceId]/agent/route";
import { POST as agentTestRoute } from "@/app/api/workspaces/[workspaceId]/agent/test/route";
import { GET as workspaceDetailRoute } from "@/app/api/workspaces/[workspaceId]/route";
import { POST as whatsappDisconnectRoute } from "@/app/api/workspaces/[workspaceId]/whatsapp/disconnect/route";
import { POST as knowledgeRoute } from "@/app/api/workspaces/[workspaceId]/knowledge/route";
import { getDb } from "@/lib/db/client";
import { aiUsage, conversations, messages } from "@/lib/db/schema";
import { AI_ENV, setEnv } from "./helpers/env";
import {
  addMemberViaApi,
  callRoute,
  connectWorkspaceDirect,
  jsonResponse,
  makeRequest,
  readBody,
  registerTestUser,
  stubFetch,
} from "./helpers/api";

function aiCompletion(content: string) {
  return jsonResponse({
    id: "chatcmpl-test",
    model: "test-model",
    choices: [{ index: 0, message: { role: "assistant", content } }],
    usage: { prompt_tokens: 120, completion_tokens: 12, total_tokens: 132 },
  });
}

describe("agent configuration", () => {
  it("returns sensible defaults for a fresh workspace", async () => {
    const user = await registerTestUser();
    const res = await callRoute(
      getAgentRoute,
      makeRequest(`/api/workspaces/${user.workspaceId}/agent`, "GET", undefined, {
        cookie: user.cookie,
      }),
      { workspaceId: user.workspaceId },
    );
    expect(res.status).toBe(200);
    const { agent } = await readBody(res);
    expect(agent).toEqual({
      workspaceId: user.workspaceId,
      name: "Cortex Assistant",
      tone: "friendly_professional",
      toneLabel: "Friendly & professional",
      instructions: expect.stringContaining("You are a helpful assistant"),
      enabled: false,
      handoffEnabled: true,
      handoffKeywords: [],
      customizedAt: null,
      updatedAt: expect.any(String),
    });
  });

  it("updates fields, normalizes keywords and marks the config as customized", async () => {
    const user = await registerTestUser();
    const res = await callRoute(
      patchAgentRoute,
      makeRequest(
        `/api/workspaces/${user.workspaceId}/agent`,
        "PATCH",
        {
          name: "  Support Buddy  ",
          tone: "warm_conversational",
          instructions: "You are the support assistant for Acme. Keep answers short.",
          handoffEnabled: true,
          handoffKeywords: [" human ", "HUMAN", "Refund", "refund"],
        },
        { cookie: user.cookie },
      ),
      { workspaceId: user.workspaceId },
    );
    expect(res.status).toBe(200);
    const { agent } = await readBody(res);
    expect(agent).toMatchObject({
      name: "Support Buddy",
      tone: "warm_conversational",
      toneLabel: "Warm & conversational",
      instructions: "You are the support assistant for Acme. Keep answers short.",
      enabled: false,
      handoffEnabled: true,
      handoffKeywords: ["human", "Refund"],
    });
    expect(agent.customizedAt).toEqual(expect.any(String));

    const detail = await readBody(
      await callRoute(
        workspaceDetailRoute,
        makeRequest(`/api/workspaces/${user.workspaceId}`, "GET", undefined, {
          cookie: user.cookie,
        }),
        { workspaceId: user.workspaceId },
      ),
    );
    const step = (key: string) => detail.setup.steps.find((s: { key: string }) => s.key === key);
    expect(step("agentConfigured").completed).toBe(true);
    expect(step("knowledgeReady").completed).toBe(false);
    expect(step("whatsappConnected").completed).toBe(false);
    expect(step("agentEnabled").completed).toBe(false);
    expect(detail.setup.completedSteps).toBe(1);
  });

  it("rejects empty patches and invalid fields", async () => {
    const user = await registerTestUser();
    const call = (body: unknown) =>
      callRoute(
        patchAgentRoute,
        makeRequest(`/api/workspaces/${user.workspaceId}/agent`, "PATCH", body, {
          cookie: user.cookie,
        }),
        { workspaceId: user.workspaceId },
      );

    const empty = await call({});
    expect(empty.status).toBe(400);
    expect((await readBody(empty)).error.code).toBe("VALIDATION_ERROR");

    const badTone = await call({ tone: "sarcastic" });
    expect(badTone.status).toBe(400);

    const shortInstructions = await call({ instructions: "too short" });
    expect(shortInstructions.status).toBe(400);

    const longName = await call({ name: "x".repeat(61) });
    expect(longName.status).toBe(400);

    const tooManyKeywords = await call({
      handoffKeywords: Array.from({ length: 21 }, (_, i) => `keyword-${i}`),
    });
    expect(tooManyKeywords.status).toBe(400);

    const emptyKeyword = await call({ handoffKeywords: ["human", ""] });
    expect(emptyKeyword.status).toBe(400);

    const longKeyword = await call({ handoffKeywords: ["x".repeat(41)] });
    expect(longKeyword.status).toBe(400);

    const longInstructions = await call({ instructions: "x".repeat(4001) });
    expect(longInstructions.status).toBe(400);
  });

  it("requires a connected WhatsApp channel to activate the agent", async () => {
    const user = await registerTestUser();
    const ws = user.workspaceId;
    const patch = (body: unknown) =>
      callRoute(
        patchAgentRoute,
        makeRequest(`/api/workspaces/${ws}/agent`, "PATCH", body, { cookie: user.cookie }),
        { workspaceId: ws },
      );

    const blocked = await patch({ enabled: true });
    expect(blocked.status).toBe(409);
    const blockedBody = await readBody(blocked);
    expect(blockedBody.error.code).toBe("WHATSAPP_NOT_CONNECTED");
    expect(blockedBody.error.message).toBe(
      "Connect a WhatsApp Business number before activating your agent.",
    );
    expect((await readBody(await patch({ name: "Still off" }))).agent.enabled).toBe(false);

    // Connecting the channel unblocks activation; disconnecting pauses it again.
    await connectWorkspaceDirect(ws, user.userId);
    const enabled = await patch({ enabled: true });
    expect(enabled.status).toBe(200);
    expect((await readBody(enabled)).agent.enabled).toBe(true);

    const disconnected = await callRoute(
      whatsappDisconnectRoute,
      makeRequest(`/api/workspaces/${ws}/whatsapp/disconnect`, "POST", undefined, {
        cookie: user.cookie,
      }),
      { workspaceId: ws },
    );
    expect(disconnected.status).toBe(200);
    expect(await readBody(disconnected)).toEqual({ connection: null, agentEnabled: false });

    const agentAfter = await readBody(
      await callRoute(
        getAgentRoute,
        makeRequest(`/api/workspaces/${ws}/agent`, "GET", undefined, { cookie: user.cookie }),
        { workspaceId: ws },
      ),
    );
    expect(agentAfter.agent.enabled).toBe(false);

    const reactivate = await patch({ enabled: true });
    expect(reactivate.status).toBe(409);
    expect((await readBody(reactivate)).error.code).toBe("WHATSAPP_NOT_CONNECTED");
  });

  it("forbids members from updating the agent", async () => {
    const owner = await registerTestUser({ name: "Owner" });
    const member = await registerTestUser({ name: "Member" });
    await addMemberViaApi(owner, owner.workspaceId, member.email, "member");
    const res = await callRoute(
      patchAgentRoute,
      makeRequest(
        `/api/workspaces/${owner.workspaceId}/agent`,
        "PATCH",
        { name: "Member Edit" },
        { cookie: member.cookie },
      ),
      { workspaceId: owner.workspaceId },
    );
    expect(res.status).toBe(403);
  });
});

describe("agent test preview (real AI, never sends WhatsApp)", () => {
  it("returns AI_NOT_CONFIGURED without calling any provider when no API key is set", async () => {
    const user = await registerTestUser();
    const { calls } = stubFetch(() => {
      throw new Error("fetch should not be called");
    });
    const res = await callRoute(
      agentTestRoute,
      makeRequest(
        `/api/workspaces/${user.workspaceId}/agent/test`,
        "POST",
        { message: "What are your opening hours?" },
        { cookie: user.cookie },
      ),
      { workspaceId: user.workspaceId },
    );
    expect(res.status).toBe(503);
    const body = await readBody(res);
    expect(body.error.code).toBe("AI_NOT_CONFIGURED");
    expect(calls).toHaveLength(0);
    expect(await getDb().select().from(aiUsage)).toHaveLength(0);
  });

  it("calls the configured OpenAI-compatible provider with knowledge and records usage only", async () => {
    setEnv(AI_ENV);
    const user = await registerTestUser();
    const ws = user.workspaceId;

    const knowledge = await callRoute(
      knowledgeRoute,
      makeRequest(
        `/api/workspaces/${ws}/knowledge`,
        "POST",
        {
          type: "text",
          title: "Opening hours",
          content: "Opening hours: Cortex Books is open Monday to Friday, 9:00 to 17:00 IST. Closed on public holidays.",
        },
        { cookie: user.cookie },
      ),
      { workspaceId: ws },
    );
    expect(knowledge.status).toBe(201);

    const { calls } = stubFetch((call) => {
      if (call.url === "https://ai.example.test/v1/chat/completions") {
        return aiCompletion("We are open Monday to Friday, 9:00 to 17:00 IST.");
      }
      throw new Error(`Unexpected fetch: ${call.url}`);
    });

    const res = await callRoute(
      agentTestRoute,
      makeRequest(
        `/api/workspaces/${ws}/agent/test`,
        "POST",
        { message: "What are your opening hours?" },
        { cookie: user.cookie },
      ),
      { workspaceId: ws },
    );
    expect(res.status).toBe(200);
    const body = await readBody(res);
    expect(body).toMatchObject({
      reply: "We are open Monday to Friday, 9:00 to 17:00 IST.",
      model: "test-model",
      provider: "testai",
      usage: { promptTokens: 120, completionTokens: 12, totalTokens: 132 },
    });
    expect(body.sources).toEqual([
      { sourceId: expect.stringMatching(/^ks_/), sourceTitle: "Opening hours", chunkIndex: 0 },
    ]);

    expect(calls).toHaveLength(1);
    expect(calls[0].init?.method).toBe("POST");
    expect((calls[0].init?.headers as Record<string, string>).Authorization).toBe(
      "Bearer sk-test-key-not-real",
    );
    expect(calls[0].body.model).toBe("test-model");
    expect(calls[0].body.messages[0].role).toBe("system");
    expect(calls[0].body.messages[0].content).toContain("Cortex Books is open Monday to Friday");
    expect(calls[0].body.messages[0].content).toContain("You are a helpful assistant");
    expect(calls[0].body.messages[1]).toEqual({
      role: "user",
      content: "What are your opening hours?",
    });

    // Real usage recorded, but no conversation/message rows were created and nothing was sent.
    const usageRows = await getDb().select().from(aiUsage);
    expect(usageRows).toHaveLength(1);
    expect(usageRows[0]).toMatchObject({
      workspaceId: ws,
      provider: "testai",
      model: "test-model",
      promptTokens: 120,
      completionTokens: 12,
      totalTokens: 132,
    });
    expect(await getDb().select().from(conversations)).toHaveLength(0);
    expect(await getDb().select().from(messages)).toHaveLength(0);
    expect(calls.some((call) => call.url.includes("graph.facebook.com"))).toBe(false);
  });

  it("maps provider failures to 502 AI_PROVIDER_ERROR without creating messages", async () => {
    setEnv(AI_ENV);
    const user = await registerTestUser();
    stubFetch(() =>
      jsonResponse({ error: { message: "Rate limit exceeded for this key" } }, 429),
    );
    const res = await callRoute(
      agentTestRoute,
      makeRequest(
        `/api/workspaces/${user.workspaceId}/agent/test`,
        "POST",
        { message: "Hello" },
        { cookie: user.cookie },
      ),
      { workspaceId: user.workspaceId },
    );
    expect(res.status).toBe(502);
    const body = await readBody(res);
    expect(body.error.code).toBe("AI_PROVIDER_ERROR");
    expect(body.error.message).toContain("Rate limit exceeded for this key");
    expect(await getDb().select().from(aiUsage)).toHaveLength(0);
    expect(await getDb().select().from(messages)).toHaveLength(0);
  });

  it("treats an empty or malformed provider response as AI_PROVIDER_ERROR", async () => {
    setEnv(AI_ENV);
    const user = await registerTestUser();
    const call = (message: string) =>
      callRoute(
        agentTestRoute,
        makeRequest(
          `/api/workspaces/${user.workspaceId}/agent/test`,
          "POST",
          { message },
          { cookie: user.cookie },
        ),
        { workspaceId: user.workspaceId },
      );

    stubFetch(() =>
      jsonResponse({ model: "test-model", choices: [{ message: { content: "   " } }] }),
    );
    const empty = await call("Hi");
    expect(empty.status).toBe(502);
    expect((await readBody(empty)).error.code).toBe("AI_PROVIDER_ERROR");

    stubFetch(() => new Response("<html>bad gateway</html>", { status: 200 }));
    const malformed = await call("Hi");
    expect(malformed.status).toBe(502);
    expect((await readBody(malformed)).error.code).toBe("AI_PROVIDER_ERROR");

    stubFetch(() => {
      throw new TypeError("network down");
    });
    const offline = await call("Hi");
    expect(offline.status).toBe(502);
    expect((await readBody(offline)).error.code).toBe("AI_PROVIDER_ERROR");
  });

  it("validates the test message and rate-limits per user", async () => {
    setEnv(AI_ENV);
    const user = await registerTestUser();
    const call = (message: unknown) =>
      callRoute(
        agentTestRoute,
        makeRequest(
          `/api/workspaces/${user.workspaceId}/agent/test`,
          "POST",
          { message },
          { cookie: user.cookie },
        ),
        { workspaceId: user.workspaceId },
      );

    expect((await call("   ")).status).toBe(400);
    expect((await call("x".repeat(2001))).status).toBe(400);

    stubFetch(() => aiCompletion("ok"));
    // The two rejected requests above also counted toward the 20/min budget.
    for (let i = 0; i < 18; i += 1) {
      const res = await call(`msg ${i}`);
      expect(res.status).toBe(200);
    }
    const limited = await call("one too many");
    expect(limited.status).toBe(429);
    const limitedBody = await readBody(limited);
    expect(limitedBody.error.code).toBe("RATE_LIMITED");
    expect(limitedBody.error.details.retryAfterSeconds).toBeGreaterThan(0);
  });
});
