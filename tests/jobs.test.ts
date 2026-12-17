import { describe, expect, it } from "vitest";
import { asc, eq } from "drizzle-orm";
import { GET as cronGetRoute, POST as cronPostRoute } from "@/app/api/internal/jobs/run/route";
import { getDb } from "@/lib/db/client";
import { aiUsage, conversations, jobs, messages } from "@/lib/db/schema";
import { enqueueJob } from "@/lib/jobs/queue";
import { recordInboundMessage } from "@/lib/conversations/service";
import { setEnv } from "./helpers/env";
import {
  AI_URL,
  setupWebhookEnv,
  setupWorkspaceFlow,
  stubPipeline,
} from "./helpers/flow";
import {
  ORIGIN,
  callRoute,
  connectWorkspaceDirect,
  jsonResponse,
  readBody,
  registerTestUser,
  stubFetch,
} from "./helpers/api";

const CRON_SECRET = "cron-secret-for-tests-0123456789";

function cronRequest(
  auth: { bearer?: string; header?: string } | null,
  opts: { method?: "GET" | "POST"; query?: string } = {},
): Request {
  const headers: Record<string, string> = {};
  if (auth?.bearer !== undefined) headers.authorization = `Bearer ${auth.bearer}`;
  if (auth?.header !== undefined) headers["x-cron-secret"] = auth.header;
  return new Request(`${ORIGIN}/api/internal/jobs/run${opts.query ? `?${opts.query}` : ""}`, {
    method: opts.method ?? "GET",
    headers,
  });
}

function runCron(
  auth: { bearer?: string; header?: string } | null,
  opts: { method?: "GET" | "POST"; query?: string } = {},
) {
  const handler = (opts.method ?? "GET") === "POST" ? cronPostRoute : cronGetRoute;
  return callRoute(handler, cronRequest(auth, opts));
}

async function jobRow(id: string) {
  const rows = await getDb().select().from(jobs).where(eq(jobs.id, id));
  return rows[0];
}

/** Seeds an inbound text message and a due job that will process it. */
async function enqueueInboundJob(
  workspaceId: string,
  input: { waId: string; inboundId: string; runAt?: Date; tag: string },
): Promise<{ jobId: string; conversationId: string; messageId: string }> {
  const stored = await recordInboundMessage({
    workspaceId,
    waId: input.waId,
    profileName: "Cron Customer",
    providerMessageId: input.inboundId,
    body: `Queued question ${input.tag}`,
  });
  const jobId = await enqueueJob({
    workspaceId,
    type: "process_inbound_message",
    payload: {
      workspaceId,
      conversationId: stored.conversationId,
      messageId: stored.messageId,
    },
    runAt: input.runAt ?? new Date(Date.now() - 1000),
  });
  return { jobId, conversationId: stored.conversationId, messageId: stored.messageId };
}

describe("cron endpoint authentication", () => {
  it("returns 503 CRON_NOT_CONFIGURED when no secret is set", async () => {
    setEnv({ CRON_SECRET: "" });
    const res = await runCron({ bearer: "anything" });
    expect(res.status).toBe(503);
    const body = await readBody(res);
    expect(body.error.code).toBe("CRON_NOT_CONFIGURED");
  });

  it("rejects missing, wrong or malformed credentials with 401", async () => {
    setEnv({ CRON_SECRET });
    for (const auth of [
      null,
      {},
      { bearer: "" },
      { bearer: "wrong-secret" },
      { header: "wrong-secret" },
      { bearer: CRON_SECRET + "x" },
      { header: CRON_SECRET.slice(0, -1) },
    ]) {
      for (const method of ["GET", "POST"] as const) {
        const res = await runCron(auth, { method });
        expect(res.status, `${method} ${JSON.stringify(auth)}`).toBe(401);
        expect((await readBody(res)).error.code).toBe("UNAUTHENTICATED");
      }
    }
  });

  it("accepts Authorization: Bearer (case-insensitive scheme) and x-cron-secret on GET and POST", async () => {
    setEnv({ CRON_SECRET });

    const bearer = await runCron({ bearer: CRON_SECRET });
    expect(bearer.status).toBe(200);
    expect(await readBody(bearer)).toEqual({ processed: 0, succeeded: 0, failed: 0 });
    expect(bearer.headers.get("cache-control")).toBe("no-store");

    const lower = await callRoute(
      cronGetRoute,
      cronRequest({ bearer: CRON_SECRET }, { query: "limit=5" }),
    );
    expect(lower.status).toBe(200);

    const mixedScheme = await callRoute(
      cronGetRoute,
      new Request(`${ORIGIN}/api/internal/jobs/run`, {
        headers: { authorization: `bEaReR ${CRON_SECRET}` },
      }),
    );
    expect(mixedScheme.status).toBe(200);

    const headerPost = await runCron({ header: CRON_SECRET }, { method: "POST", query: "limit=1" });
    expect(headerPost.status).toBe(200);
    expect(await readBody(headerPost)).toEqual({ processed: 0, succeeded: 0, failed: 0 });

    const headerGet = await runCron({ header: CRON_SECRET });
    expect(headerGet.status).toBe(200);
  });

  it("validates the limit query parameter after authentication", async () => {
    setEnv({ CRON_SECRET });
    for (const limit of ["0", "51", "abc", "-1", "1.5"]) {
      const res = await runCron({ bearer: CRON_SECRET }, { query: `limit=${limit}` });
      expect(res.status, limit).toBe(400);
      expect((await readBody(res)).error.code).toBe("VALIDATION_ERROR");
    }
    const max = await runCron({ bearer: CRON_SECRET }, { query: "limit=50" });
    expect(max.status).toBe(200);
    // Auth failures take precedence over query validation.
    const unauth = await runCron({ bearer: "wrong" }, { query: "limit=abc" });
    expect(unauth.status).toBe(401);
  });
});

describe("cron job processing", () => {
  it("processes due jobs only, honours limit ordering, and replies through AI + WhatsApp", async () => {
    setupWebhookEnv();
    setEnv({ CRON_SECRET });

    const a = await setupWorkspaceFlow({ name: "Workspace A" });
    const bUser = await registerTestUser({ name: "Workspace B Owner" });
    const b = { user: bUser, ws: bUser.workspaceId };
    await connectWorkspaceDirect(b.ws, b.user.userId, {
      enableAgent: true,
      phoneNumberId: "5555555550002",
      wabaId: "7777777770002",
      accessToken: "EAAG-token-b",
    });

    const aFirst = await enqueueInboundJob(a.ws, {
      waId: "919000000201",
      inboundId: "wamid.job.a1",
      runAt: new Date(Date.now() - 3000),
      tag: "A1",
    });
    const bFirst = await enqueueInboundJob(b.ws, {
      waId: "919000000202",
      inboundId: "wamid.job.b1",
      runAt: new Date(Date.now() - 2000),
      tag: "B1",
    });
    const futureRunAt = new Date(Date.now() + 60 * 60 * 1000);
    const bFuture = await enqueueInboundJob(b.ws, {
      waId: "919000000203",
      inboundId: "wamid.job.b2",
      runAt: futureRunAt,
      tag: "B2-future",
    });

    const pipeline = stubPipeline({ aiText: "Here is your queued answer." });

    // limit=1 processes only the earliest due job (A1).
    const first = await runCron({ bearer: CRON_SECRET }, { query: "limit=1" });
    expect(first.status).toBe(200);
    expect(await readBody(first)).toEqual({ processed: 1, succeeded: 1, failed: 0 });

    expect(await jobRow(aFirst.jobId)).toMatchObject({
      status: "completed",
      attempts: 1,
      lastError: null,
    });
    expect(await jobRow(bFirst.jobId)).toMatchObject({ status: "queued", attempts: 0 });
    expect((await jobRow(bFuture.jobId)).status).toBe("queued");
    expect(pipeline.aiCalls).toHaveLength(1);
    expect(pipeline.graphCalls).toHaveLength(1);

    // Second run picks up B1; the future job is still untouched.
    const second = await runCron({ header: CRON_SECRET }, { method: "POST" });
    expect(second.status).toBe(200);
    expect(await readBody(second)).toEqual({ processed: 1, succeeded: 1, failed: 0 });
    expect(await jobRow(bFirst.jobId)).toMatchObject({ status: "completed", attempts: 1 });
    expect(await jobRow(bFuture.jobId)).toMatchObject({ status: "queued", attempts: 0 });
    expect(pipeline.aiCalls).toHaveLength(2);
    expect(pipeline.graphCalls).toHaveLength(2);

    // The future job is not due even on repeated runs.
    const third = await readBody(await runCron({ bearer: CRON_SECRET }));
    expect(third).toEqual({ processed: 0, succeeded: 0, failed: 0 });

    const db = getDb();
    const allMessages = await db.select().from(messages);
    const outbound = allMessages.filter((m) => m.direction === "outbound");
    expect(outbound).toHaveLength(2);
    expect(outbound.every((m) => m.status === "sent" && m.role === "assistant" && m.aiGenerated)).toBe(true);
    expect(outbound.map((m) => m.body)).toEqual([
      "Here is your queued answer.",
      "Here is your queued answer.",
    ]);
    const usageRows = await db.select().from(aiUsage);
    expect(usageRows).toHaveLength(2);
    // The future message lives in its own conversation and is still unanswered.
    expect(bFuture.conversationId).not.toBe(bFirst.conversationId);
    const [convBFuture] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, bFuture.conversationId));
    expect(convBFuture.unreadCount).toBe(1);
    expect(convBFuture.lastMessagePreview).toBe("Queued question B2-future");
    const futureMessages = allMessages.filter((m) => m.conversationId === bFuture.conversationId);
    expect(futureMessages.map((m) => m.direction)).toEqual(["inbound"]);
  });

  it("completes handoff jobs without retrying when the AI provider fails", async () => {
    setupWebhookEnv();
    setEnv({ CRON_SECRET });
    const { ws } = await setupWorkspaceFlow();
    const queued = await enqueueInboundJob(ws, {
      waId: "919000000204",
      inboundId: "wamid.job.aierr",
      tag: "AI-error",
    });
    stubFetch((call) => {
      if (call.url === AI_URL) {
        return jsonResponse({ error: { message: "provider overloaded" } }, 503);
      }
      throw new Error(`Unexpected fetch: ${call.url}`);
    });

    const res = await runCron({ bearer: CRON_SECRET });
    expect(res.status).toBe(200);
    expect(await readBody(res)).toEqual({ processed: 1, succeeded: 1, failed: 0 });

    expect(await jobRow(queued.jobId)).toMatchObject({
      status: "completed",
      attempts: 1,
      lastError: null,
    });
    const [conversation] = await getDb()
      .select()
      .from(conversations)
      .where(eq(conversations.id, queued.conversationId));
    expect(conversation).toMatchObject({
      status: "needs_human",
      aiEnabled: false,
      handoffReason: "ai_error",
    });
    const outbound = (await getDb().select().from(messages)).filter((m) => m.direction === "outbound");
    expect(outbound).toHaveLength(0);
  });

  it("completes jobs whose inbound message no longer exists without side effects", async () => {
    setEnv({ CRON_SECRET });
    const user = await registerTestUser();
    await enqueueJob({
      workspaceId: user.workspaceId,
      type: "process_inbound_message",
      payload: {
        workspaceId: user.workspaceId,
        conversationId: "conv_missing",
        messageId: "msg_missing",
      },
      runAt: new Date(Date.now() - 1000),
    });
    const rows = await getDb().select().from(jobs);
    const res = await runCron({ bearer: CRON_SECRET });
    expect(await readBody(res)).toEqual({ processed: 1, succeeded: 1, failed: 0 });
    expect(await jobRow(rows[0].id)).toMatchObject({ status: "completed", attempts: 1, lastError: null });
  });
});

describe("job retry and failure semantics", () => {
  it("re-queues a throwing job with backoff, hides it until due, then fails it after max attempts", async () => {
    setEnv({ CRON_SECRET });
    const user = await registerTestUser();
    const db = getDb();
    const badJobId = "job_bad_payload";
    const start = Date.now();
    await db.insert(jobs).values({
      id: badJobId,
      workspaceId: user.workspaceId,
      type: "process_inbound_message",
      payload: "{not valid json",
      status: "queued",
      attempts: 0,
      maxAttempts: 2,
      runAt: new Date(start - 5000),
      createdAt: new Date(start - 5000),
      updatedAt: new Date(start - 5000),
    });

    // Attempt 1: throws while parsing the payload → re-queued with backoff.
    const first = await runCron({ bearer: CRON_SECRET });
    expect(first.status).toBe(200);
    expect(await readBody(first)).toEqual({ processed: 1, succeeded: 0, failed: 1 });
    const afterFirst = await jobRow(badJobId);
    expect(afterFirst.status).toBe("queued");
    expect(afterFirst.attempts).toBe(1);
    expect(afterFirst.lastError).toBeTruthy();
    expect(afterFirst.runAt.getTime()).toBeGreaterThan(Date.now() + 10_000);

    // Not due yet: a second run processes nothing.
    const notDue = await runCron({ bearer: CRON_SECRET });
    expect(await readBody(notDue)).toEqual({ processed: 0, succeeded: 0, failed: 0 });
    expect((await jobRow(badJobId)).attempts).toBe(1);

    // Make it due again: attempt 2 reaches maxAttempts → permanently failed.
    await db
      .update(jobs)
      .set({ runAt: new Date(Date.now() - 1000) })
      .where(eq(jobs.id, badJobId));
    const second = await runCron({ bearer: CRON_SECRET });
    expect(await readBody(second)).toEqual({ processed: 1, succeeded: 0, failed: 1 });
    const afterSecond = await jobRow(badJobId);
    expect(afterSecond.status).toBe("failed");
    expect(afterSecond.attempts).toBe(2);
    expect(afterSecond.lastError).toBeTruthy();

    // Failed jobs are never picked up again, even if their runAt is in the past.
    const third = await runCron({ bearer: CRON_SECRET });
    expect(await readBody(third)).toEqual({ processed: 0, succeeded: 0, failed: 0 });
  });

  it("fails unknown job types permanently on the first attempt", async () => {
    setEnv({ CRON_SECRET });
    const user = await registerTestUser();
    await getDb()
      .insert(jobs)
      .values({
        id: "job_unknown_type",
        workspaceId: user.workspaceId,
        type: "mystery_job",
        payload: "{}",
        status: "queued",
        attempts: 0,
        maxAttempts: 5,
        runAt: new Date(Date.now() - 1000),
      });

    const res = await runCron({ bearer: CRON_SECRET });
    expect(await readBody(res)).toEqual({ processed: 1, succeeded: 0, failed: 1 });
    const row = await jobRow("job_unknown_type");
    expect(row).toMatchObject({
      status: "failed",
      attempts: 1,
      lastError: "Unknown job type: mystery_job",
    });
    const again = await runCron({ bearer: CRON_SECRET });
    expect(await readBody(again)).toEqual({ processed: 0, succeeded: 0, failed: 0 });
  });

  it("orders due jobs by runAt then creation time", async () => {
    setEnv({ CRON_SECRET });
    const user = await registerTestUser();
    const db = getDb();
    const base = Date.now() - 10_000;
    const rows = [
      { id: "job_order_c", runAt: new Date(base + 200), createdAt: new Date(base) },
      { id: "job_order_a", runAt: new Date(base), createdAt: new Date(base + 1) },
      { id: "job_order_b", runAt: new Date(base + 100), createdAt: new Date(base + 2) },
    ];
    for (const r of rows) {
      await db.insert(jobs).values({
        id: r.id,
        workspaceId: user.workspaceId,
        type: "process_inbound_message",
        payload: JSON.stringify({ workspaceId: user.workspaceId, conversationId: "c", messageId: "m" }),
        status: "queued",
        attempts: 0,
        maxAttempts: 3,
        runAt: r.runAt,
        createdAt: r.createdAt,
        updatedAt: r.createdAt,
      });
    }
    // limit=2 claims the two earliest by runAt (a then b).
    const res = await runCron({ bearer: CRON_SECRET }, { query: "limit=2" });
    expect(await readBody(res)).toEqual({ processed: 2, succeeded: 2, failed: 0 });
    const all = await db.select().from(jobs).orderBy(asc(jobs.runAt));
    expect(all.map((j) => [j.id, j.status])).toEqual([
      ["job_order_a", "completed"],
      ["job_order_b", "completed"],
      ["job_order_c", "queued"],
    ]);
    const rest = await runCron({ bearer: CRON_SECRET });
    expect(await readBody(rest)).toEqual({ processed: 1, succeeded: 1, failed: 0 });
  });
});
