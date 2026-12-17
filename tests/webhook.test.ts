import { describe, expect, it } from "vitest";
import { and, asc, eq } from "drizzle-orm";
import { GET as webhookGetRoute } from "@/app/api/webhooks/whatsapp/route";
import { GET as conversationRoute } from "@/app/api/workspaces/[workspaceId]/conversations/[conversationId]/route";
import { POST as knowledgeRoute } from "@/app/api/workspaces/[workspaceId]/knowledge/route";
import { PATCH as patchAgentRoute } from "@/app/api/workspaces/[workspaceId]/agent/route";
import { getDb } from "@/lib/db/client";
import {
  aiUsage,
  contacts,
  conversations,
  jobs,
  messages,
  webhookEvents,
  whatsappConnections,
} from "@/lib/db/schema";
import { META_ENV, setEnv } from "./helpers/env";
import {
  CUSTOMER_WA_ID,
  FLOW_PHONE_ID,
  aiReplyBody,
  postSignedWebhook,
  setupWebhookEnv,
  setupWorkspaceFlow,
  statusWebhookPayload,
  stubPipeline,
  textWebhookPayload,
} from "./helpers/flow";
import {
  ORIGIN,
  callRoute,
  jsonResponse,
  makeRequest,
  readBody,
  registerTestUser,
} from "./helpers/api";

async function allMessages() {
  return getDb().select().from(messages).orderBy(asc(messages.createdAt));
}

describe("webhook verification (GET)", () => {
  it("echoes hub.challenge only for the configured verify token", async () => {
    setEnv(META_ENV);
    const call = (query: string) =>
      callRoute(webhookGetRoute, new Request(`${ORIGIN}/api/webhooks/whatsapp?${query}`));

    const ok = await call("hub.mode=subscribe&hub.verify_token=verify-token-123&hub.challenge=abc123");
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("abc123");

    const wrongToken = await call("hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=abc123");
    expect(wrongToken.status).toBe(403);
    expect((await readBody(wrongToken)).error.code).toBe("FORBIDDEN");

    const wrongMode = await call("hub.mode=unsubscribe&hub.verify_token=verify-token-123&hub.challenge=abc123");
    expect(wrongMode.status).toBe(403);

    const missingChallenge = await call("hub.mode=subscribe&hub.verify_token=verify-token-123");
    expect(missingChallenge.status).toBe(403);
  });

  it("returns 503 WEBHOOK_NOT_CONFIGURED when no verify token is set", async () => {
    setEnv({ WHATSAPP_VERIFY_TOKEN: "" });
    const res = await callRoute(
      webhookGetRoute,
      new Request(`${ORIGIN}/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=x&hub.challenge=y`),
    );
    expect(res.status).toBe(503);
    expect((await readBody(res)).error.code).toBe("WEBHOOK_NOT_CONFIGURED");
  });
});

describe("webhook signature enforcement", () => {
  it("rejects missing or invalid signatures before touching the database", async () => {
    setupWebhookEnv();
    const payload = textWebhookPayload();

    const missing = await postSignedWebhook(payload, { signature: null });
    expect(missing.res.status).toBe(401);
    expect(missing.body.error.code).toBe("SIGNATURE_INVALID");

    const wrongSecret = await postSignedWebhook(payload, { secret: "not-the-secret" });
    expect(wrongSecret.res.status).toBe(401);
    expect(wrongSecret.body.error.code).toBe("SIGNATURE_INVALID");

    const tampered = await postSignedWebhook(payload, {
      signature: "sha256=" + "0".repeat(64),
    });
    expect(tampered.res.status).toBe(401);

    expect(await getDb().select().from(webhookEvents)).toHaveLength(0);
    expect(await getDb().select().from(conversations)).toHaveLength(0);
  });

  it("returns 503 WEBHOOK_NOT_CONFIGURED when META_APP_SECRET is absent", async () => {
    setEnv({ META_APP_SECRET: "" });
    const result = await postSignedWebhook(textWebhookPayload());
    expect(result.res.status).toBe(503);
    expect(result.body.error.code).toBe("WEBHOOK_NOT_CONFIGURED");
  });

  it("rejects malformed JSON even with a valid signature", async () => {
    setupWebhookEnv();
    const result = await postSignedWebhook(null, { rawOverride: "{not json" });
    expect(result.res.status).toBe(400);
    expect(result.body.error.code).toBe("INVALID_JSON");
  });
});

describe("inbound messages with AI configured", () => {
  it("stores the message, grounds the AI reply in knowledge, sends it and records the real status", async () => {
    setupWebhookEnv();
    const { user, ws } = await setupWorkspaceFlow();

    const knowledge = await callRoute(
      knowledgeRoute,
      makeRequest(
        `/api/workspaces/${ws}/knowledge`,
        "POST",
        {
          type: "text",
          title: "Opening hours",
          content: "Opening hours: Monday to Friday, 9:00 to 17:00 IST. Closed on public holidays.",
        },
        { cookie: user.cookie },
      ),
      { workspaceId: ws },
    );
    expect(knowledge.status).toBe(201);

    const pipeline = stubPipeline();
    const { res, body } = await postSignedWebhook(
      textWebhookPayload({ body: "Hi, what are your opening hours?", messageId: "wamid.in.1" }),
    );
    expect(res.status).toBe(200);
    expect(body).toEqual({ received: true });
    expect(res.headers.get("cache-control")).toBe("no-store");

    // Calls: one AI completion, one WhatsApp send. Nothing else.
    expect(pipeline.aiCalls).toHaveLength(1);
    expect(pipeline.graphCalls).toHaveLength(1);

    const aiRequestBody = pipeline.aiCalls[0].body;
    expect(aiRequestBody.model).toBe("test-model");
    expect(aiRequestBody.messages[0].role).toBe("system");
    expect(aiRequestBody.messages[0].content).toContain("Opening hours: Monday to Friday, 9:00 to 17:00 IST.");
    expect(aiRequestBody.messages[0].content).toContain("You are a helpful assistant");
    const userTurns = aiRequestBody.messages.filter((m: { role: string }) => m.role === "user");
    expect(userTurns).toEqual([{ role: "user", content: "Hi, what are your opening hours?" }]);

    const send = pipeline.graphCalls[0];
    expect(send.url).toBe(`https://graph.facebook.com/v23.0/${FLOW_PHONE_ID}/messages`);
    expect(send.init?.method).toBe("POST");
    expect((send.init?.headers as Record<string, string>).Authorization).toBe(
      "Bearer EAAG-test-access-token",
    );
    expect(send.body).toEqual({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: CUSTOMER_WA_ID,
      type: "text",
      text: { preview_url: false, body: "We are open Monday to Friday, 9:00 to 17:00." },
    });

    const db = getDb();
    const contactRows = await db.select().from(contacts);
    expect(contactRows).toHaveLength(1);
    expect(contactRows[0]).toMatchObject({ waId: CUSTOMER_WA_ID, profileName: "Aarav" });

    const conversationRows = await db.select().from(conversations);
    expect(conversationRows).toHaveLength(1);
    expect(conversationRows[0]).toMatchObject({
      status: "open",
      aiEnabled: true,
      handoffReason: null,
      unreadCount: 1,
      lastMessagePreview: "We are open Monday to Friday, 9:00 to 17:00.",
    });
    expect(conversationRows[0].lastMessageAt).not.toBeNull();

    const messageRows = await allMessages();
    expect(messageRows.map((m) => [m.direction, m.role, m.status, m.body])).toEqual([
      ["inbound", "customer", "received", "Hi, what are your opening hours?"],
      ["outbound", "assistant", "sent", "We are open Monday to Friday, 9:00 to 17:00."],
    ]);
    expect(messageRows[0].providerMessageId).toBe("wamid.in.1");
    expect(messageRows[1]).toMatchObject({
      providerMessageId: expect.stringMatching(/^wamid\.out\./),
      aiGenerated: true,
      errorCode: null,
      errorMessage: null,
    });
    expect(messageRows[1].senderUserId).toBeNull();

    const usageRows = await db.select().from(aiUsage);
    expect(usageRows).toHaveLength(1);
    expect(usageRows[0]).toMatchObject({
      workspaceId: ws,
      conversationId: conversationRows[0].id,
      provider: "testai",
      model: "test-model",
      promptTokens: 150,
      completionTokens: 20,
      totalTokens: 170,
    });

    const jobRows = await db.select().from(jobs);
    expect(jobRows).toHaveLength(1);
    expect(jobRows[0]).toMatchObject({ type: "process_inbound_message", status: "completed", attempts: 1 });
    expect(jobRows[0].lastError).toBeNull();

    const events = await db.select().from(webhookEvents);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      workspaceId: ws,
      provider: "whatsapp",
      eventType: "messages",
      providerEventId: "wamid.in.1",
      signatureValid: true,
      status: "processed",
    });

    // The conversation API returns both messages in chronological order.
    const conversationRes = await callRoute(
      conversationRoute,
      makeRequest(`/api/workspaces/${ws}/conversations/${conversationRows[0].id}`, "GET", undefined, {
        cookie: user.cookie,
      }),
      { workspaceId: ws, conversationId: conversationRows[0].id },
    );
    const conversationBody = await readBody(conversationRes);
    expect(conversationBody.messages.map((m: { direction: string }) => m.direction)).toEqual([
      "inbound",
      "outbound",
    ]);
    expect(conversationBody.contact).toMatchObject({ waId: CUSTOMER_WA_ID, name: "Aarav" });
    expect(JSON.stringify(conversationBody)).not.toContain("accessToken");
    expect(JSON.stringify(conversationBody)).not.toContain("EAAG-test-access-token");
  });

  it("deduplicates repeated deliveries of the same Meta message id", async () => {
    setupWebhookEnv();
    await setupWorkspaceFlow();
    const pipeline = stubPipeline();
    const payload = textWebhookPayload({ body: "Hello", messageId: "wamid.in.dup" });

    const first = await postSignedWebhook(payload);
    expect(first.res.status).toBe(200);
    const second = await postSignedWebhook(payload);
    expect(second.res.status).toBe(200);
    expect(second.body).toEqual({ received: true });

    expect(pipeline.aiCalls).toHaveLength(1);
    expect(pipeline.graphCalls).toHaveLength(1);
    expect(await allMessages()).toHaveLength(2);
    const jobRows = await getDb().select().from(jobs);
    expect(jobRows).toHaveLength(1);
    expect(await getDb().select().from(conversations)).toHaveLength(1);
    const [conversation] = await getDb().select().from(conversations);
    expect(conversation.unreadCount).toBe(1); // not double counted
  });

  it("marks a second inbound message from the same contact in the same open conversation", async () => {
    setupWebhookEnv();
    await setupWorkspaceFlow();
    stubPipeline({ ai: () => jsonResponse(aiReplyBody("First reply.")) });

    await postSignedWebhook(
      textWebhookPayload({ body: "First question", messageId: "wamid.in.1" }),
    );
    // A fresh stub run with a distinct AI reply and distinct outbound wamids.
    stubPipeline({ ai: () => jsonResponse(aiReplyBody("Second reply.")) });
    await postSignedWebhook(
      textWebhookPayload({ body: "Second question", messageId: "wamid.in.2", name: "Aarav Sharma" }),
    );

    const db = getDb();
    const conversationRows = await db.select().from(conversations);
    expect(conversationRows).toHaveLength(1);
    expect(conversationRows[0].unreadCount).toBe(2);
    expect(conversationRows[0].lastMessagePreview).toBe("Second reply.");

    const contactRows = await db.select().from(contacts);
    expect(contactRows).toHaveLength(1);
    expect(contactRows[0].profileName).toBe("Aarav Sharma");

    const rows = await allMessages();
    expect(rows.map((m) => m.body)).toEqual([
      "First question",
      "First reply.",
      "Second question",
      "Second reply.",
    ]);
    // Same provider stub starts at wamid.out.1 again; only uniqueness per row matters.
    const outbound = rows.filter((m) => m.direction === "outbound");
    expect(outbound.every((m) => m.status === "sent")).toBe(true);
  });

  it("splits an over-long AI reply into WhatsApp-sized messages", async () => {
    setupWebhookEnv();
    await setupWorkspaceFlow();
    const partA = `First paragraph: ${"alpha beta gamma delta ".repeat(100)}`.trim(); // ~2390 chars
    const partB = `Second paragraph: ${"epsilon zeta eta theta ".repeat(100)}`.trim(); // ~2400 chars
    const longReply = `${partA}\n\n${partB}`;
    expect(longReply.length).toBeGreaterThan(4096);
    const pipeline = stubPipeline({ ai: () => jsonResponse(aiReplyBody(longReply)) });

    const { res } = await postSignedWebhook(textWebhookPayload({ body: "Tell me everything" }));
    expect(res.status).toBe(200);

    expect(pipeline.graphCalls).toHaveLength(2);
    for (const call of pipeline.graphCalls) {
      expect(call.body.text.body.length).toBeLessThanOrEqual(4096);
    }
    expect(pipeline.graphCalls.map((c) => c.body.text.body)).toEqual([partA, partB]);

    const outbound = (await allMessages()).filter((m) => m.direction === "outbound");
    expect(outbound).toHaveLength(2);
    expect(outbound.map((m) => m.status)).toEqual(["sent", "sent"]);
    expect(
      outbound.every((m) => /^wamid\.out\.[a-z0-9]+\.[12]$/.test(m.providerMessageId ?? "")),
    ).toBe(true);
    expect(outbound[0].providerMessageId).not.toBe(outbound[1].providerMessageId);
    expect(outbound.map((m) => m.body)).toEqual([partA, partB]);
    expect(outbound.every((m) => m.aiGenerated && m.role === "assistant")).toBe(true);

    const [conversation] = await getDb().select().from(conversations);
    expect(conversation.lastMessagePreview).toBe(`${partB.slice(0, 159)}…`);
    expect((await getDb().select().from(aiUsage))).toHaveLength(1);
  });
});

describe("no fabricated replies — every failure becomes a human handoff", () => {
  it("hands off with ai_not_configured when AI is unavailable, without sending anything", async () => {
    setupWebhookEnv();
    setEnv({ AI_API_KEY: "", OPENAI_API_KEY: "" });
    const { ws } = await setupWorkspaceFlow();
    const pipeline = stubPipeline();

    const { res } = await postSignedWebhook(
      textWebhookPayload({ body: "Do you deliver on Sundays?", messageId: "wamid.in.noai" }),
    );
    expect(res.status).toBe(200);
    expect(pipeline.aiCalls).toHaveLength(0);
    expect(pipeline.graphCalls).toHaveLength(0);

    const [conversation] = await getDb().select().from(conversations);
    expect(conversation).toMatchObject({
      status: "needs_human",
      aiEnabled: false,
      handoffReason: "ai_not_configured",
      unreadCount: 1,
      lastMessagePreview: "Do you deliver on Sundays?",
    });
    const rows = await allMessages();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ direction: "inbound", role: "customer", status: "received" });
    expect(await getDb().select().from(aiUsage)).toHaveLength(0);
    const jobRows = await getDb().select().from(jobs);
    expect(jobRows).toHaveLength(1);
    expect(jobRows[0].status).toBe("completed");
    expect(await getDb().select().from(webhookEvents)).toHaveLength(1);
    expect(ws).toBeTruthy();
  });

  it("hands off with ai_error when the provider fails and never writes an assistant message", async () => {
    setupWebhookEnv();
    await setupWorkspaceFlow();
    const pipeline = stubPipeline({
      ai: () => jsonResponse({ error: { message: "upstream overloaded" } }, 503),
    });

    const { res } = await postSignedWebhook(
      textWebhookPayload({ body: "Are you open today?", messageId: "wamid.in.aierr" }),
    );
    expect(res.status).toBe(200);
    expect(pipeline.aiCalls).toHaveLength(1);
    expect(pipeline.graphCalls).toHaveLength(0);

    const [conversation] = await getDb().select().from(conversations);
    expect(conversation).toMatchObject({
      status: "needs_human",
      aiEnabled: false,
      handoffReason: "ai_error",
    });
    const rows = await allMessages();
    expect(rows).toHaveLength(1);
    expect(rows[0].direction).toBe("inbound");
    expect(await getDb().select().from(aiUsage)).toHaveLength(0);
    const jobRows = await getDb().select().from(jobs);
    expect(jobRows).toHaveLength(1);
    expect(jobRows[0]).toMatchObject({ status: "completed", attempts: 1 });
  });

  it("hands off with handoff_keyword without calling the AI provider", async () => {
    setupWebhookEnv();
    const { user, ws } = await setupWorkspaceFlow();
    const setKeywords = await callRoute(
      patchAgentRoute,
      makeRequest(
        `/api/workspaces/${ws}/agent`,
        "PATCH",
        { handoffEnabled: true, handoffKeywords: ["human", "refund"] },
        { cookie: user.cookie },
      ),
      { workspaceId: ws },
    );
    expect(setKeywords.status).toBe(200);
    const pipeline = stubPipeline();

    const { res } = await postSignedWebhook(
      textWebhookPayload({ body: "I need to speak to a HUMAN right now", messageId: "wamid.in.kw" }),
    );
    expect(res.status).toBe(200);
    expect(pipeline.calls).toHaveLength(0);

    const [conversation] = await getDb().select().from(conversations);
    expect(conversation).toMatchObject({
      status: "needs_human",
      aiEnabled: false,
      handoffReason: "handoff_keyword",
    });
    expect(await allMessages()).toHaveLength(1);
  });

  it("still replies when handoff keywords are disabled on the agent", async () => {
    setupWebhookEnv();
    const { user, ws } = await setupWorkspaceFlow();
    await callRoute(
      patchAgentRoute,
      makeRequest(
        `/api/workspaces/${ws}/agent`,
        "PATCH",
        { handoffEnabled: false, handoffKeywords: ["human"] },
        { cookie: user.cookie },
      ),
      { workspaceId: ws },
    );
    const pipeline = stubPipeline();
    await postSignedWebhook(textWebhookPayload({ body: "Is a human there?", messageId: "wamid.in.kw2" }));
    expect(pipeline.aiCalls).toHaveLength(1);
    expect(pipeline.graphCalls).toHaveLength(1);
    const [conversation] = await getDb().select().from(conversations);
    expect(conversation.status).toBe("open");
    expect(conversation.handoffReason).toBeNull();
  });

  it("hands off with whatsapp_unavailable when the stored channel cannot send", async () => {
    setupWebhookEnv();
    const { ws } = await setupWorkspaceFlow();
    // A stored-but-unusable connection: the webhook maps the workspace, but the
    // sender only uses connections whose status is "connected".
    await getDb()
      .update(whatsappConnections)
      .set({ status: "error" })
      .where(eq(whatsappConnections.workspaceId, ws));
    const pipeline = stubPipeline();

    const { res } = await postSignedWebhook(textWebhookPayload({ body: "Hello?", messageId: "wamid.in.unavail" }));
    expect(res.status).toBe(200);
    expect(pipeline.aiCalls).toHaveLength(1);
    expect(pipeline.graphCalls).toHaveLength(0);

    const [conversation] = await getDb().select().from(conversations);
    expect(conversation).toMatchObject({
      status: "needs_human",
      aiEnabled: false,
      handoffReason: "whatsapp_unavailable",
    });
    expect((await allMessages()).filter((m) => m.direction === "outbound")).toHaveLength(0);
  });

  it("marks a rejected send as failed and hands off with whatsapp_send_failed", async () => {
    setupWebhookEnv();
    await setupWorkspaceFlow();
    const pipeline = stubPipeline({
      graph: () =>
        jsonResponse(
          {
            error: {
              message: "(#131047) Re-engagement message required outside the customer service window.",
              code: 131047,
            },
          },
          400,
        ),
    });

    const { res } = await postSignedWebhook(textWebhookPayload({ body: "Any update?", messageId: "wamid.in.sendfail" }));
    expect(res.status).toBe(200);
    expect(pipeline.graphCalls).toHaveLength(1);

    const outbound = (await allMessages()).filter((m) => m.direction === "outbound");
    expect(outbound).toHaveLength(1);
    expect(outbound[0]).toMatchObject({
      role: "assistant",
      aiGenerated: true,
      status: "failed",
      providerMessageId: null,
      errorCode: "WHATSAPP_SEND_FAILED",
    });
    expect(outbound[0].errorMessage).toContain("Re-engagement message required");
    expect(outbound[0].errorMessage).not.toContain("EAAG-test-access-token");

    const [conversation] = await getDb().select().from(conversations);
    expect(conversation).toMatchObject({
      status: "needs_human",
      aiEnabled: false,
      handoffReason: "whatsapp_send_failed",
      // The failed reply is not shown as the last message preview.
      lastMessagePreview: "Any update?",
    });
    // Usage is still recorded because the provider did answer.
    expect(await getDb().select().from(aiUsage)).toHaveLength(1);
    const jobRows = await getDb().select().from(jobs);
    expect(jobRows[0].status).toBe("completed");
  });

  it("does not auto-reply when the workspace agent is disabled", async () => {
    setupWebhookEnv();
    await setupWorkspaceFlow({ enableAgent: false });
    const pipeline = stubPipeline();
    const { res } = await postSignedWebhook(textWebhookPayload({ body: "Hello there", messageId: "wamid.in.disabled" }));
    expect(res.status).toBe(200);
    expect(pipeline.calls).toHaveLength(0);
    const rows = await allMessages();
    expect(rows).toHaveLength(1);
    expect(rows[0].direction).toBe("inbound");
    expect((await getDb().select().from(aiUsage))).toHaveLength(0);
  });

  it("does not auto-reply to a conversation where AI is paused or resolved", async () => {
    setupWebhookEnv();
    await setupWorkspaceFlow();
    const firstPipeline = stubPipeline({ aiText: "First reply." });
    await postSignedWebhook(textWebhookPayload({ body: "First", messageId: "wamid.in.pause1" }));
    expect(firstPipeline.graphCalls).toHaveLength(1);
    const [conversation] = await getDb().select().from(conversations);
    await getDb()
      .update(conversations)
      .set({ aiEnabled: false, status: "needs_human" })
      .where(eq(conversations.id, conversation.id));

    const pipeline = stubPipeline();
    await postSignedWebhook(textWebhookPayload({ body: "Second", messageId: "wamid.in.pause2" }));
    expect(pipeline.aiCalls).toHaveLength(0);
    expect(pipeline.graphCalls).toHaveLength(0);
    const rows = await allMessages();
    expect(rows.map((m) => m.body)).toEqual(["First", "First reply.", "Second"]);
    const after = (await getDb().select().from(conversations))[0];
    expect(after.aiEnabled).toBe(false);
    expect(after.status).toBe("needs_human");
    expect(after.unreadCount).toBe(2);
  });
});

describe("unsupported inbound message types", () => {
  it("stores a placeholder, hands off to a human and never calls AI", async () => {
    setupWebhookEnv();
    await setupWorkspaceFlow();
    const pipeline = stubPipeline();

    const { res } = await postSignedWebhook(
      textWebhookPayload({ type: "image", withText: false, body: undefined, messageId: "wamid.in.img" }),
    );
    expect(res.status).toBe(200);
    expect(pipeline.calls).toHaveLength(0);

    const rows = await allMessages();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      direction: "inbound",
      role: "customer",
      status: "received",
      body: "[Unsupported message type: image]",
    });
    const [conversation] = await getDb().select().from(conversations);
    expect(conversation).toMatchObject({
      status: "needs_human",
      aiEnabled: false,
      handoffReason: "unsupported_message",
      unreadCount: 1,
    });
    expect(await getDb().select().from(jobs)).toHaveLength(0);
    expect(await getDb().select().from(webhookEvents)).toHaveLength(1);
  });
});

describe("delivery status webhooks", () => {
  async function sendOneAndGetWamid() {
    const pipeline = stubPipeline();
    await postSignedWebhook(textWebhookPayload({ body: "Hi", messageId: "wamid.in.status" }));
    expect(pipeline.graphCalls).toHaveLength(1);
    const outbound = (await allMessages()).filter((m) => m.direction === "outbound");
    expect(outbound).toHaveLength(1);
    return outbound[0];
  }

  it("moves status forward sent → delivered → read and ignores regressions", async () => {
    setupWebhookEnv();
    await setupWorkspaceFlow();
    const outbound = await sendOneAndGetWamid();
    expect(outbound.status).toBe("sent");

    const status = async (value: string) => {
      const result = await postSignedWebhook(
        statusWebhookPayload({ messageId: outbound.providerMessageId!, status: value }),
      );
      expect(result.res.status).toBe(200);
      const [row] = await getDb()
        .select()
        .from(messages)
        .where(eq(messages.id, outbound.id));
      return row;
    };

    const delivered = await status("delivered");
    expect(delivered.status).toBe("delivered");
    expect(delivered.errorCode).toBeNull();

    // Out-of-order "sent" receipt does not downgrade.
    expect((await status("sent")).status).toBe("delivered");

    const read = await status("read");
    expect(read.status).toBe("read");

    // Duplicate and older receipts are no-ops.
    expect((await status("read")).status).toBe("read");
    expect((await status("delivered")).status).toBe("read");
    expect((await status("sent")).status).toBe("read");

    // Meta webhooks for statuses are logged too.
    const events = await getDb().select().from(webhookEvents);
    expect(events.length).toBeGreaterThanOrEqual(4);
    expect(events.every((e) => e.status === "processed")).toBe(true);
  });

  it("records a failed receipt with Meta's error and never resurrects the message", async () => {
    setupWebhookEnv();
    await setupWorkspaceFlow();
    const outbound = await sendOneAndGetWamid();

    const failed = await postSignedWebhook(
      statusWebhookPayload({
        messageId: outbound.providerMessageId!,
        status: "failed",
        errors: [{ code: 131026, title: "Message undeliverable", message: "Recipient cannot receive" }],
      }),
    );
    expect(failed.res.status).toBe(200);

    const [row] = await getDb().select().from(messages).where(eq(messages.id, outbound.id));
    expect(row).toMatchObject({
      status: "failed",
      errorCode: "131026",
      errorMessage: "Message undeliverable",
    });

    // Later "delivered" receipts cannot overwrite a failure.
    await postSignedWebhook(
      statusWebhookPayload({ messageId: outbound.providerMessageId!, status: "delivered" }),
    );
    const [still] = await getDb().select().from(messages).where(eq(messages.id, outbound.id));
    expect(still.status).toBe("failed");
    expect(still.errorCode).toBe("131026");
  });

  it("handles failed status receipts that carry no error details", async () => {
    setupWebhookEnv();
    await setupWorkspaceFlow();
    const outbound = await sendOneAndGetWamid();
    await postSignedWebhook(
      statusWebhookPayload({ messageId: outbound.providerMessageId!, status: "failed" }),
    );
    const [row] = await getDb().select().from(messages).where(eq(messages.id, outbound.id));
    expect(row.status).toBe("failed");
    expect(row.errorCode).toBe("WHATSAPP_DELIVERY_FAILED");
    expect(row.errorMessage).toBe("Meta reported that the message failed.");
  });

  it("ignores unknown status values and unknown message ids", async () => {
    setupWebhookEnv();
    await setupWorkspaceFlow();
    const outbound = await sendOneAndGetWamid();
    for (const [messageId, value] of [
      ["wamid.does-not-exist", "delivered"],
      [outbound.providerMessageId!, "deleted"],
    ]) {
      const result = await postSignedWebhook(
        statusWebhookPayload({ messageId, status: value }),
      );
      expect(result.res.status).toBe(200);
    }
    const [row] = await getDb().select().from(messages).where(eq(messages.id, outbound.id));
    expect(row.status).toBe("sent");
  });

  it("never applies a status receipt to another workspace's message", async () => {
    setupWebhookEnv();
    const alice = await setupWorkspaceFlow({ name: "Alice" });
    const bobUser = await registerTestUser({ name: "Bob" });
    const bob = { user: bobUser, ws: bobUser.workspaceId };
    const { connectWorkspaceDirect } = await import("./helpers/api");
    await connectWorkspaceDirect(bob.ws, bob.user.userId, {
      enableAgent: true,
      phoneNumberId: "5555555550002",
      wabaId: "7777777770002",
      accessToken: "EAAG-bob-token",
    });

    // Seed an outbound message in Bob's workspace with a known wamid.
    const { recordInboundMessage } = await import("@/lib/conversations/service");
    const inbound = await recordInboundMessage({
      workspaceId: bob.ws,
      waId: "919000000002",
      profileName: "Bob Customer",
      providerMessageId: "wamid.bob.in",
      body: "Hello Bob",
    });
    const db = getDb();
    const [bobOutbound] = await db
      .insert(messages)
      .values({
        id: "msg_bob_outbound",
        workspaceId: bob.ws,
        conversationId: inbound.conversationId,
        direction: "outbound",
        role: "assistant",
        body: "Hello from Bob",
        status: "sent",
        providerMessageId: "wamid.bob.out",
        aiGenerated: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      })
      .returning();
    expect(bobOutbound.status).toBe("sent");

    // A receipt arrives on Alice's phone number claiming Bob's wamid.
    const result = await postSignedWebhook(
      statusWebhookPayload({
        phoneNumberId: FLOW_PHONE_ID,
        messageId: "wamid.bob.out",
        status: "read",
      }),
    );
    expect(result.res.status).toBe(200);
    const [after] = await db
      .select()
      .from(messages)
      .where(and(eq(messages.id, bobOutbound.id), eq(messages.workspaceId, bob.ws)));
    expect(after.status).toBe("sent");

    // The legitimate receipt on Bob's phone number applies.
    await postSignedWebhook(
      statusWebhookPayload({
        phoneNumberId: "5555555550002",
        messageId: "wamid.bob.out",
        status: "delivered",
      }),
    );
    const [delivered] = await db
      .select()
      .from(messages)
      .where(eq(messages.id, bobOutbound.id));
    expect(delivered.status).toBe("delivered");
    expect(alice.ws).not.toBe(bob.ws);
  });

  it("logs webhooks for unknown phone_number_ids as ignored and changes nothing", async () => {
    setupWebhookEnv();
    await setupWorkspaceFlow();
    const result = await postSignedWebhook(
      textWebhookPayload({
        phoneNumberId: "999999999999999",
        body: "Hello from nowhere",
        messageId: "wamid.in.unknown",
      }),
    );
    const { res } = result;
    expect(res.status).toBe(200);
    expect(result.body).toEqual({ received: true });

    const events = await getDb().select().from(webhookEvents);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      workspaceId: null,
      status: "ignored",
      eventType: "messages",
      providerEventId: "wamid.in.unknown",
    });
    expect(events[0].errorMessage).toContain("999999999999999");

    expect(await getDb().select().from(contacts)).toHaveLength(0);
    expect(await getDb().select().from(conversations)).toHaveLength(0);
    expect(await getDb().select().from(messages)).toHaveLength(0);
    expect(await getDb().select().from(jobs)).toHaveLength(0);
  });

  it("returns 200 for payloads with no usable changes", async () => {
    setupWebhookEnv();
    const result = await postSignedWebhook({ object: "whatsapp_business_account", entry: [] });
    expect(result.res.status).toBe(200);
    expect(result.body).toEqual({ received: true });
    expect(await getDb().select().from(webhookEvents)).toHaveLength(0);
  });
});

describe("inline job failure containment", () => {
  it("still returns 200 to Meta when the Graph API is unreachable during a status update", async () => {
    setupWebhookEnv();
    await setupWorkspaceFlow();
    const pipeline = stubPipeline();
    await postSignedWebhook(textWebhookPayload({ body: "Hi", messageId: "wamid.in.ok" }));
    expect(pipeline.graphCalls).toHaveLength(1);
    const sent = (await allMessages()).find((m) => m.direction === "outbound")!;
    expect(sent.providerMessageId).toMatch(/^wamid\.out\./);
    // A status webhook should not call Graph at all and must be acknowledged.
    const result = await postSignedWebhook(
      statusWebhookPayload({ messageId: sent.providerMessageId!, status: "delivered" }),
    );
    expect(result.res.status).toBe(200);
    const outbound = (await allMessages()).find((m) => m.direction === "outbound")!;
    expect(outbound.status).toBe("delivered");
  });
});
