import { describe, expect, it } from "vitest";
import { GET as analyticsRoute } from "@/app/api/workspaces/[workspaceId]/analytics/route";
import { GET as usageRoute } from "@/app/api/workspaces/[workspaceId]/usage/route";
import { getDb } from "@/lib/db/client";
import { aiUsage, contacts, conversations, messages } from "@/lib/db/schema";
import { analyticsRange } from "@/lib/analytics/service";
import {
  addMemberViaApi,
  callRoute,
  makeRequest,
  readBody,
  registerTestUser,
} from "./helpers/api";

const DAY_MS = 24 * 60 * 60 * 1000;

function utcToday(now = new Date()): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

/** A deterministic timestamp `offset` UTC days before today (today = now). */
function daysAgo(offset: number, now = new Date()): Date {
  if (offset === 0) return now;
  return new Date(utcToday(now).getTime() - offset * DAY_MS + 12 * 60 * 60 * 1000);
}

function keyOf(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function analytics(
  user: { cookie: string; workspaceId: string },
  query = "",
  workspaceId = user.workspaceId,
) {
  return callRoute(
    analyticsRoute,
    makeRequest(
      `/api/workspaces/${workspaceId}/analytics${query ? `?${query}` : ""}`,
      "GET",
      undefined,
      { cookie: user.cookie },
    ),
    { workspaceId },
  );
}

function usage(
  user: { cookie: string; workspaceId: string },
  query = "",
  workspaceId = user.workspaceId,
) {
  return callRoute(
    usageRoute,
    makeRequest(
      `/api/workspaces/${workspaceId}/usage${query ? `?${query}` : ""}`,
      "GET",
      undefined,
      { cookie: user.cookie },
    ),
    { workspaceId },
  );
}

const EMPTY_DELIVERY = { queued: 0, sending: 0, sent: 0, delivered: 0, read: 0, failed: 0 };

async function seedWorkspace(workspaceId: string) {
  const db = getDb();
  const now = new Date();

  const contactRows = [
    { id: "ctc_a1", waId: "919000000101", name: "Asha", day: 2 },
    { id: "ctc_a2", waId: "919000000102", name: "Bilal", day: 1 },
    { id: "ctc_a3", waId: "919000000103", name: "Chen", day: 0 },
    { id: "ctc_a4", waId: "919000000104", name: "Old Contact", day: 40 },
  ].map((c) => ({
    id: c.id,
    workspaceId,
    waId: c.waId,
    profileName: c.name,
    createdAt: daysAgo(c.day, now),
    updatedAt: daysAgo(c.day, now),
  }));
  await db.insert(contacts).values(contactRows);

  const created = (offset: number) => daysAgo(offset, now);
  await db.insert(conversations).values([
    {
      id: "conv_a1",
      workspaceId,
      contactId: "ctc_a1",
      status: "open",
      aiEnabled: true,
      lastMessageAt: created(2),
      createdAt: created(2),
      updatedAt: created(2),
    },
    {
      id: "conv_a2",
      workspaceId,
      contactId: "ctc_a2",
      status: "needs_human",
      aiEnabled: false,
      handoffReason: "ai_error",
      lastMessageAt: created(1),
      createdAt: created(1),
      updatedAt: created(1),
    },
    {
      id: "conv_a3",
      workspaceId,
      contactId: "ctc_a3",
      status: "resolved",
      aiEnabled: true,
      lastMessageAt: null,
      createdAt: created(0),
      updatedAt: created(0),
    },
    {
      id: "conv_old",
      workspaceId,
      contactId: "ctc_a4",
      status: "resolved",
      aiEnabled: true,
      lastMessageAt: created(40),
      createdAt: created(40),
      updatedAt: created(40),
    },
  ]);

  const message = (
    id: string,
    conversationId: string,
    day: number,
    fields: {
      direction: "inbound" | "outbound";
      role: "customer" | "assistant" | "human";
      status: "received" | "queued" | "sending" | "sent" | "delivered" | "read" | "failed";
      aiGenerated?: boolean;
    },
  ) => {
    const at = daysAgo(day, now);
    return {
      id,
      workspaceId,
      conversationId,
      direction: fields.direction,
      role: fields.role,
      body: `Body of ${id}`,
      status: fields.status,
      aiGenerated: fields.aiGenerated ?? false,
      createdAt: at,
      updatedAt: at,
      ...(fields.direction === "inbound"
        ? { providerMessageId: `wamid.${id}` }
        : { providerMessageId: `wamid.prov.${id}` }),
    };
  };

  await db.insert(messages).values([
    message("msg_a_in1", "conv_a1", 2, { direction: "inbound", role: "customer", status: "received" }),
    message("msg_a_ai_sent", "conv_a1", 2, {
      direction: "outbound",
      role: "assistant",
      status: "sent",
      aiGenerated: true,
    }),
    message("msg_a_in2", "conv_a2", 1, { direction: "inbound", role: "customer", status: "received" }),
    message("msg_a_ai_read", "conv_a2", 1, {
      direction: "outbound",
      role: "assistant",
      status: "read",
      aiGenerated: true,
    }),
    message("msg_a_human_del", "conv_a2", 1, {
      direction: "outbound",
      role: "human",
      status: "delivered",
    }),
    message("msg_a_ai_failed", "conv_a2", 1, {
      direction: "outbound",
      role: "assistant",
      status: "failed",
      aiGenerated: true,
    }),
    message("msg_old_in", "conv_old", 40, { direction: "inbound", role: "customer", status: "received" }),
    message("msg_old_ai_sent", "conv_old", 40, {
      direction: "outbound",
      role: "assistant",
      status: "sent",
      aiGenerated: true,
    }),
  ]);

  const usageRow = (
    id: string,
    conversationId: string,
    day: number,
    provider: string,
    model: string,
    prompt: number,
    completion: number,
  ) => ({
    id,
    workspaceId,
    conversationId,
    provider,
    model,
    promptTokens: prompt,
    completionTokens: completion,
    totalTokens: prompt + completion,
    createdAt: daysAgo(day, now),
  });

  await db.insert(aiUsage).values([
    usageRow("use_1", "conv_a1", 2, "testai", "test-model", 100, 20),
    usageRow("use_2", "conv_a2", 1, "testai", "test-model", 50, 10),
    usageRow("use_3", "conv_a2", 1, "other", "other-model", 80, 5),
    usageRow("use_old", "conv_old", 40, "testai", "test-model", 999, 999),
  ]);
}

describe("analytics", () => {
  it("returns honest zeroes and a null resolution rate for an empty workspace", async () => {
    const user = await registerTestUser();
    const dayKeys: string[] = [];
    for (let i = 6; i >= 0; i -= 1) dayKeys.push(keyOf(daysAgo(i)));

    const res = await analytics(user);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await readBody(res);

    expect(body.range.days).toBe(7);
    expect(body.range.from).toBe(new Date(utcToday().getTime() - 6 * DAY_MS).toISOString());
    expect(new Date(body.range.to).toISOString()).toBe(body.range.to);
    expect(body.totals).toEqual({
      conversationsStarted: 0,
      peopleReached: 0,
      inboundMessages: 0,
      aiRepliesSent: 0,
      humanRepliesSent: 0,
      outboundMessages: 0,
      delivery: { ...EMPTY_DELIVERY },
    });
    expect(body.conversations).toEqual({
      total: 0,
      open: 0,
      needsHuman: 0,
      resolved: 0,
      resolutionRate: null,
    });
    expect(body.daily.map((d: { date: string }) => d.date)).toEqual(dayKeys);
    expect(body.daily).toHaveLength(7);
    for (const entry of body.daily) {
      expect(entry).toEqual({
        date: expect.any(String),
        conversationsStarted: 0,
        inboundMessages: 0,
        aiRepliesSent: 0,
        humanRepliesSent: 0,
      });
    }
  });

  it("computes range totals, delivery breakdown, daily buckets and the all-time snapshot from stored rows", async () => {
    const user = await registerTestUser();
    await seedWorkspace(user.workspaceId);

    const res = await analytics(user);
    expect(res.status).toBe(200);
    const body = await readBody(res);

    expect(body.range.days).toBe(7);
    expect(body.range.from).toBe(new Date(utcToday().getTime() - 6 * DAY_MS).toISOString());

    // Old rows (40 days ago) are outside the 7-day range.
    expect(body.totals).toEqual({
      conversationsStarted: 3,
      peopleReached: 2,
      inboundMessages: 2,
      aiRepliesSent: 2, // sent + read; the failed AI reply is excluded
      humanRepliesSent: 1, // delivered
      outboundMessages: 4, // all outbound rows in range, by current status
      delivery: { queued: 0, sending: 0, sent: 1, delivered: 1, read: 1, failed: 1 },
    });

    // Conversations snapshot covers the whole workspace, regardless of range.
    expect(body.conversations).toEqual({
      total: 4,
      open: 1,
      needsHuman: 1,
      resolved: 2,
      resolutionRate: 0.5,
    });

    const byDate = new Map(body.daily.map((d: { date: string }) => [d.date, d]));
    expect(body.daily).toHaveLength(7);
    expect(byDate.get(keyOf(daysAgo(2)))).toEqual({
      date: keyOf(daysAgo(2)),
      conversationsStarted: 1,
      inboundMessages: 1,
      aiRepliesSent: 1,
      humanRepliesSent: 0,
    });
    expect(byDate.get(keyOf(daysAgo(1)))).toEqual({
      date: keyOf(daysAgo(1)),
      conversationsStarted: 1,
      inboundMessages: 1,
      aiRepliesSent: 1,
      humanRepliesSent: 1,
    });
    expect(byDate.get(keyOf(daysAgo(0)))).toEqual({
      date: keyOf(daysAgo(0)),
      conversationsStarted: 1,
      inboundMessages: 0,
      aiRepliesSent: 0,
      humanRepliesSent: 0,
    });
    // Empty days are present with zeroes.
    expect(byDate.get(keyOf(daysAgo(3)))).toEqual({
      date: keyOf(daysAgo(3)),
      conversationsStarted: 0,
      inboundMessages: 0,
      aiRepliesSent: 0,
      humanRepliesSent: 0,
    });
  });

  it("respects the days window for range metrics but not for the conversation snapshot", async () => {
    const user = await registerTestUser();
    await seedWorkspace(user.workspaceId);

    const oneDay = await readBody(await analytics(user, "days=1"));
    expect(oneDay.range.days).toBe(1);
    expect(oneDay.range.from).toBe(utcToday().toISOString());
    expect(oneDay.daily).toHaveLength(1);
    expect(oneDay.daily[0].date).toBe(keyOf(daysAgo(0)));
    expect(oneDay.totals).toEqual({
      conversationsStarted: 1,
      peopleReached: 0,
      inboundMessages: 0,
      aiRepliesSent: 0,
      humanRepliesSent: 0,
      outboundMessages: 0,
      delivery: { ...EMPTY_DELIVERY },
    });
    expect(oneDay.conversations).toEqual({
      total: 4,
      open: 1,
      needsHuman: 1,
      resolved: 2,
      resolutionRate: 0.5,
    });

    const ninety = await readBody(await analytics(user, "days=90"));
    expect(ninety.range.days).toBe(90);
    expect(ninety.daily).toHaveLength(90);
    expect(ninety.totals).toEqual({
      conversationsStarted: 4,
      peopleReached: 3,
      inboundMessages: 3,
      aiRepliesSent: 3,
      humanRepliesSent: 1,
      outboundMessages: 5,
      delivery: { queued: 0, sending: 0, sent: 2, delivered: 1, read: 1, failed: 1 },
    });
    const oldEntry = ninety.daily.find((d: { date: string }) => d.date === keyOf(daysAgo(40)));
    expect(oldEntry).toEqual({
      date: keyOf(daysAgo(40)),
      conversationsStarted: 1,
      inboundMessages: 1,
      aiRepliesSent: 1,
      humanRepliesSent: 0,
    });

    // analyticsRange helper is the single source of truth for the window.
    const now = new Date("2026-03-01T08:30:00.000Z");
    expect(analyticsRange(7, now)).toEqual({
      from: new Date("2026-02-23T00:00:00.000Z"),
      to: now,
    });
    expect(analyticsRange(1, now).from).toEqual(new Date("2026-03-01T00:00:00.000Z"));
  });

  it("validates days and enforces workspace isolation and auth", async () => {
    const alice = await registerTestUser({ name: "Alice" });
    const bob = await registerTestUser({ name: "Bob" });
    const member = await registerTestUser({ name: "Member" });
    await addMemberViaApi(alice, alice.workspaceId, member.email, "member");
    await seedWorkspace(alice.workspaceId);

    for (const query of ["days=0", "days=91", "days=abc", "days=1.5", "days=-3"]) {
      const badAnalytics = await analytics(alice, query);
      expect(badAnalytics.status, query).toBe(400);
      expect((await readBody(badAnalytics)).error.code).toBe("VALIDATION_ERROR");
      const badUsage = await usage(alice, query);
      expect(badUsage.status, query).toBe(400);
      expect((await readBody(badUsage)).error.code).toBe("VALIDATION_ERROR");
    }

    // Another workspace sees only its own (empty) data.
    const bobBody = await readBody(await analytics(bob));
    expect(bobBody.totals.outboundMessages).toBe(0);
    expect(bobBody.conversations.total).toBe(0);
    expect(bobBody.conversations.resolutionRate).toBeNull();

    const bobProbe = await analytics(bob, "", alice.workspaceId);
    expect(bobProbe.status).toBe(404);
    expect((await readBody(bobProbe)).error.code).toBe("NOT_FOUND");

    // Members can read workspace analytics and usage.
    const memberView = await analytics(member, "days=7", alice.workspaceId);
    expect(memberView.status).toBe(200);
    expect((await readBody(memberView)).totals.inboundMessages).toBe(2);
    const memberUsage = await usage(member, "days=30", alice.workspaceId);
    expect(memberUsage.status).toBe(200);

    const unauth = await callRoute(
      analyticsRoute,
      makeRequest(`/api/workspaces/${alice.workspaceId}/analytics`, "GET"),
      { workspaceId: alice.workspaceId },
    );
    expect(unauth.status).toBe(401);
    expect((await readBody(unauth)).error.code).toBe("UNAUTHENTICATED");
  });
});

describe("usage", () => {
  it("returns zeroed AI and WhatsApp usage with day buckets for an empty workspace", async () => {
    const user = await registerTestUser();
    const res = await usage(user);
    expect(res.status).toBe(200);
    const body = await readBody(res);

    expect(body.period.days).toBe(30);
    expect(body.period.from).toBe(new Date(utcToday().getTime() - 29 * DAY_MS).toISOString());
    expect(body.ai).toMatchObject({
      requests: 0,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      byModel: [],
    });
    expect(body.ai.byDay).toHaveLength(30);
    expect(body.ai.byDay[0]).toEqual({ date: expect.any(String), requests: 0, totalTokens: 0 });
    expect(body.ai.byDay[29].date).toBe(keyOf(daysAgo(0)));
    expect(body.whatsapp).toEqual({
      inboundMessages: 0,
      outboundMessages: 0,
      byStatus: { ...EMPTY_DELIVERY },
    });
  });

  it("aggregates real AI tokens per day and model, and WhatsApp message statuses", async () => {
    const user = await registerTestUser();
    await seedWorkspace(user.workspaceId);

    const res = await usage(user);
    expect(res.status).toBe(200);
    const body = await readBody(res);

    expect(body.period.days).toBe(30);
    expect(body.ai).toMatchObject({
      requests: 3,
      promptTokens: 230,
      completionTokens: 35,
      totalTokens: 265,
    });
    expect(body.ai.byModel).toEqual([
      { provider: "testai", model: "test-model", requests: 2, totalTokens: 180 },
      { provider: "other", model: "other-model", requests: 1, totalTokens: 85 },
    ]);
    expect(body.ai.byDay).toHaveLength(30);
    const byDate = new Map(body.ai.byDay.map((d: { date: string }) => [d.date, d]));
    expect(byDate.get(keyOf(daysAgo(2)))).toEqual({
      date: keyOf(daysAgo(2)),
      requests: 1,
      totalTokens: 120,
    });
    expect(byDate.get(keyOf(daysAgo(1)))).toEqual({
      date: keyOf(daysAgo(1)),
      requests: 2,
      totalTokens: 145,
    });
    expect(byDate.get(keyOf(daysAgo(0)))).toEqual({
      date: keyOf(daysAgo(0)),
      requests: 0,
      totalTokens: 0,
    });

    expect(body.whatsapp).toEqual({
      inboundMessages: 2,
      outboundMessages: 4,
      byStatus: { queued: 0, sending: 0, sent: 1, delivered: 1, read: 1, failed: 1 },
    });
  });

  it("includes older rows when the requested window is larger", async () => {
    const user = await registerTestUser();
    await seedWorkspace(user.workspaceId);

    const oneDay = await readBody(await usage(user, "days=1"));
    expect(oneDay.ai.requests).toBe(0);
    expect(oneDay.ai.byDay).toHaveLength(1);
    expect(oneDay.whatsapp).toEqual({
      inboundMessages: 0,
      outboundMessages: 0,
      byStatus: { ...EMPTY_DELIVERY },
    });

    const ninety = await readBody(await usage(user, "days=90"));
    expect(ninety.ai).toMatchObject({
      requests: 4,
      promptTokens: 1229,
      completionTokens: 1034,
      totalTokens: 2263,
    });
    expect(ninety.ai.byModel[0]).toEqual({
      provider: "testai",
      model: "test-model",
      requests: 3,
      totalTokens: 2178,
    });
    expect(ninety.whatsapp).toEqual({
      inboundMessages: 3,
      outboundMessages: 5,
      byStatus: { queued: 0, sending: 0, sent: 2, delivered: 1, read: 1, failed: 1 },
    });
  });

  it("keeps workspace data isolated and validates auth", async () => {
    const alice = await registerTestUser({ name: "Alice" });
    const bob = await registerTestUser({ name: "Bob" });
    await seedWorkspace(alice.workspaceId);

    const bobBody = await readBody(await usage(bob));
    expect(bobBody.ai.requests).toBe(0);
    expect(bobBody.ai.totalTokens).toBe(0);
    expect(bobBody.whatsapp.outboundMessages).toBe(0);
    expect(bobBody.whatsapp.inboundMessages).toBe(0);

    const bobProbe = await usage(bob, "", alice.workspaceId);
    expect(bobProbe.status).toBe(404);

    const unauth = await callRoute(
      usageRoute,
      makeRequest(`/api/workspaces/${alice.workspaceId}/usage`, "GET"),
      { workspaceId: alice.workspaceId },
    );
    expect(unauth.status).toBe(401);
    expect((await readBody(unauth)).error.code).toBe("UNAUTHENTICATED");
  });
});
