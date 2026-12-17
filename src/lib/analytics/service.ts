import { and, count, countDistinct, eq, gte } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { aiUsage, conversations, messages } from "@/lib/db/schema";

const DAY_MS = 24 * 60 * 60 * 1000;

function startOfUtcDay(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

function dayKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** From = start of the UTC day `days - 1` days ago, so today is included. */
export function analyticsRange(days: number, now = new Date()): { from: Date; to: Date } {
  const today = startOfUtcDay(now);
  return { from: new Date(today.getTime() - (days - 1) * DAY_MS), to: now };
}

function dayKeys(days: number, now: Date): string[] {
  const keys: string[] = [];
  const today = startOfUtcDay(now);
  for (let i = days - 1; i >= 0; i -= 1) {
    keys.push(dayKey(new Date(today.getTime() - i * DAY_MS)));
  }
  return keys;
}

const EMPTY_DELIVERY = { queued: 0, sending: 0, sent: 0, delivered: 0, read: 0, failed: 0 };

function round4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

export type AnalyticsResponse = Awaited<ReturnType<typeof getWorkspaceAnalytics>>;

/**
 * Conversation and message analytics for a workspace, computed only from
 * stored rows. Empty workspaces produce real zeroes; resolutionRate is null
 * when there are no conversations so the UI can show "—" instead of a fake 0%.
 */
export async function getWorkspaceAnalytics(workspaceId: string, days: number, now = new Date()) {
  const db = getDb();
  const { from, to } = analyticsRange(days, now);
  const keys = dayKeys(days, now);

  const daily = new Map(
    keys.map((date) => [
      date,
      { date, conversationsStarted: 0, inboundMessages: 0, aiRepliesSent: 0, humanRepliesSent: 0 },
    ]),
  );

  const [messageRows, conversationStartRows, peopleRows, statusRows] = await Promise.all([
    db
      .select({
        direction: messages.direction,
        role: messages.role,
        status: messages.status,
        aiGenerated: messages.aiGenerated,
        createdAt: messages.createdAt,
      })
      .from(messages)
      .where(and(eq(messages.workspaceId, workspaceId), gte(messages.createdAt, from))),
    db
      .select({ createdAt: conversations.createdAt })
      .from(conversations)
      .where(and(eq(conversations.workspaceId, workspaceId), gte(conversations.createdAt, from))),
    db
      .select({ value: countDistinct(conversations.contactId) })
      .from(messages)
      .innerJoin(conversations, eq(messages.conversationId, conversations.id))
      .where(
        and(
          eq(messages.workspaceId, workspaceId),
          eq(conversations.workspaceId, workspaceId),
          eq(messages.direction, "inbound"),
          gte(messages.createdAt, from),
        ),
      ),
    db
      .select({ status: conversations.status, value: count() })
      .from(conversations)
      .where(eq(conversations.workspaceId, workspaceId))
      .groupBy(conversations.status),
  ]);

  let inboundMessages = 0;
  let aiRepliesSent = 0;
  let humanRepliesSent = 0;
  const delivery: Record<keyof typeof EMPTY_DELIVERY, number> = { ...EMPTY_DELIVERY };

  for (const row of messageRows) {
    const bucket = daily.get(dayKey(row.createdAt));
    if (row.direction === "inbound") {
      inboundMessages += 1;
      if (bucket) bucket.inboundMessages += 1;
      continue;
    }
    if (row.status in delivery) {
      delivery[row.status as keyof typeof EMPTY_DELIVERY] += 1;
    }
    const counted = row.status === "sent" || row.status === "delivered" || row.status === "read";
    if (!counted) continue;
    if (row.role === "assistant" && row.aiGenerated) {
      aiRepliesSent += 1;
      if (bucket) bucket.aiRepliesSent += 1;
    } else if (row.role === "human") {
      humanRepliesSent += 1;
      if (bucket) bucket.humanRepliesSent += 1;
    }
  }

  for (const row of conversationStartRows) {
    const bucket = daily.get(dayKey(row.createdAt));
    if (bucket) bucket.conversationsStarted += 1;
  }

  const statusCounts: Record<string, number> = {};
  for (const row of statusRows) {
    statusCounts[row.status] = Number(row.value);
  }
  const totalConversations = Object.values(statusCounts).reduce((sum, value) => sum + value, 0);
  const resolved = statusCounts.resolved ?? 0;

  const outboundMessages =
    delivery.queued + delivery.sending + delivery.sent + delivery.delivered + delivery.read + delivery.failed;

  return {
    range: { days, from: from.toISOString(), to: to.toISOString() },
    totals: {
      conversationsStarted: conversationStartRows.length,
      peopleReached: Number(peopleRows[0]?.value ?? 0),
      inboundMessages,
      aiRepliesSent,
      humanRepliesSent,
      outboundMessages,
      delivery,
    },
    conversations: {
      total: totalConversations,
      open: statusCounts.open ?? 0,
      needsHuman: statusCounts.needs_human ?? 0,
      resolved,
      resolutionRate: totalConversations > 0 ? round4(resolved / totalConversations) : null,
    },
    daily: keys.map((key) => daily.get(key)!),
  };
}

export type UsageResponse = Awaited<ReturnType<typeof getWorkspaceUsage>>;

/** AI token usage and WhatsApp message volume for a workspace. */
export async function getWorkspaceUsage(workspaceId: string, days: number, now = new Date()) {
  const db = getDb();
  const { from, to } = analyticsRange(days, now);
  const keys = dayKeys(days, now);

  const [usageRows, messageRows] = await Promise.all([
    db
      .select({
        provider: aiUsage.provider,
        model: aiUsage.model,
        promptTokens: aiUsage.promptTokens,
        completionTokens: aiUsage.completionTokens,
        totalTokens: aiUsage.totalTokens,
        createdAt: aiUsage.createdAt,
      })
      .from(aiUsage)
      .where(and(eq(aiUsage.workspaceId, workspaceId), gte(aiUsage.createdAt, from))),
    db
      .select({ direction: messages.direction, status: messages.status })
      .from(messages)
      .where(and(eq(messages.workspaceId, workspaceId), gte(messages.createdAt, from))),
  ]);

  const byDay = new Map(keys.map((date) => [date, { date, requests: 0, totalTokens: 0 }]));
  const byModel = new Map<
    string,
    { provider: string; model: string; requests: number; totalTokens: number }
  >();

  let promptTokens = 0;
  let completionTokens = 0;
  let totalTokens = 0;

  for (const row of usageRows) {
    promptTokens += row.promptTokens;
    completionTokens += row.completionTokens;
    totalTokens += row.totalTokens;
    const day = byDay.get(dayKey(row.createdAt));
    if (day) {
      day.requests += 1;
      day.totalTokens += row.totalTokens;
    }
    const modelKey = `${row.provider}\u0000${row.model}`;
    const existing = byModel.get(modelKey) ?? {
      provider: row.provider,
      model: row.model,
      requests: 0,
      totalTokens: 0,
    };
    existing.requests += 1;
    existing.totalTokens += row.totalTokens;
    byModel.set(modelKey, existing);
  }

  const byStatus = { ...EMPTY_DELIVERY };
  let inboundMessages = 0;
  let outboundMessages = 0;
  for (const row of messageRows) {
    if (row.direction === "inbound") {
      inboundMessages += 1;
      continue;
    }
    outboundMessages += 1;
    if (row.status in byStatus) {
      byStatus[row.status as keyof typeof byStatus] += 1;
    }
  }

  return {
    period: { days, from: from.toISOString(), to: to.toISOString() },
    ai: {
      requests: usageRows.length,
      promptTokens,
      completionTokens,
      totalTokens,
      byDay: keys.map((key) => byDay.get(key)!),
      byModel: [...byModel.values()].sort(
        (a, b) => b.totalTokens - a.totalTokens || a.provider.localeCompare(b.provider) || a.model.localeCompare(b.model),
      ),
    },
    whatsapp: {
      inboundMessages,
      outboundMessages,
      byStatus,
    },
  };
}
