import { and, count, desc, eq, like, lt, or, sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import {
  contacts,
  conversations,
  messages,
  type ContactRow,
  type ConversationRow,
  type MessageRow,
} from "@/lib/db/schema";
import { Errors } from "@/lib/api/errors";
import { newId } from "@/lib/ids";
import { recordAudit } from "@/lib/audit";
import { decryptSecret } from "@/lib/security/crypto";
import {
  WhatsAppApiError,
  sendWhatsAppText,
} from "@/lib/whatsapp/client";
import { getActiveConnection } from "@/lib/whatsapp/connection";

export const PREVIEW_LENGTH = 160;
export const MAX_MANUAL_MESSAGE_LENGTH = 4096;

export function previewOf(body: string): string {
  const collapsed = body.replace(/\s+/g, " ").trim();
  return collapsed.length > PREVIEW_LENGTH ? `${collapsed.slice(0, PREVIEW_LENGTH - 1)}…` : collapsed;
}

export async function upsertContact(
  workspaceId: string,
  waId: string,
  profileName: string | null,
): Promise<ContactRow> {
  const db = getDb();
  const existing = await db
    .select()
    .from(contacts)
    .where(and(eq(contacts.workspaceId, workspaceId), eq(contacts.waId, waId)))
    .limit(1);

  if (existing[0]) {
    const current = existing[0];
    if (profileName && profileName !== current.profileName) {
      await db
        .update(contacts)
        .set({ profileName, updatedAt: new Date() })
        .where(and(eq(contacts.id, current.id), eq(contacts.workspaceId, workspaceId)));
      return { ...current, profileName };
    }
    return current;
  }

  const now = new Date();
  const row: ContactRow = {
    id: newId("ctc"),
    workspaceId,
    waId,
    profileName,
    createdAt: now,
    updatedAt: now,
  };
  await db.insert(contacts).values(row);
  return row;
}

export async function findConversation(
  workspaceId: string,
  conversationId: string,
): Promise<{ conversation: ConversationRow; contact: ContactRow }> {
  const rows = await getDb()
    .select({ conversation: conversations, contact: contacts })
    .from(conversations)
    .innerJoin(contacts, eq(conversations.contactId, contacts.id))
    .where(and(eq(conversations.id, conversationId), eq(conversations.workspaceId, workspaceId)))
    .limit(1);
  const row = rows[0];
  if (!row) {
    throw Errors.notFound("Conversation not found.");
  }
  return row;
}

/** Reuses the contact's latest non-resolved conversation, otherwise opens a new one. */
export async function findOrCreateConversation(
  workspaceId: string,
  contactId: string,
): Promise<ConversationRow> {
  const db = getDb();
  const rows = await db
    .select()
    .from(conversations)
    .where(
      and(
        eq(conversations.workspaceId, workspaceId),
        eq(conversations.contactId, contactId),
      ),
    )
    .orderBy(desc(conversations.createdAt))
    .limit(20);

  const open = rows.find((row) => row.status !== "resolved");
  if (open) return open;

  const now = new Date();
  const row: ConversationRow = {
    id: newId("conv"),
    workspaceId,
    contactId,
    status: "open",
    aiEnabled: true,
    handoffReason: null,
    lastMessagePreview: null,
    lastMessageAt: null,
    unreadCount: 0,
    createdAt: now,
    updatedAt: now,
  };
  await db.insert(conversations).values(row);
  return row;
}

export async function markConversationNeedsHuman(input: {
  workspaceId: string;
  conversationId: string;
  reason: string;
}): Promise<void> {
  await getDb()
    .update(conversations)
    .set({
      status: "needs_human",
      aiEnabled: false,
      handoffReason: input.reason,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(conversations.id, input.conversationId),
        eq(conversations.workspaceId, input.workspaceId),
      ),
    );
}

export async function touchConversationOutbound(input: {
  workspaceId: string;
  conversationId: string;
  body: string;
  when?: Date;
}): Promise<void> {
  const when = input.when ?? new Date();
  await getDb()
    .update(conversations)
    .set({
      lastMessageAt: when,
      lastMessagePreview: previewOf(input.body),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(conversations.id, input.conversationId),
        eq(conversations.workspaceId, input.workspaceId),
      ),
    );
}

export type RecordInboundResult = {
  duplicate: boolean;
  conversationId: string;
  messageId: string;
  needsHuman: boolean;
};

/**
 * Stores an inbound WhatsApp message idempotently (deduplicated by Meta's
 * message id). Non-text messages are stored with a placeholder body and
 * handed to a human instead of being auto-answered. Enqueues the AI reply job
 * for text messages; the caller runs the queue.
 */
export async function recordInboundMessage(input: {
  workspaceId: string;
  waId: string;
  profileName: string | null;
  providerMessageId: string;
  body: string;
  unsupportedType?: string;
}): Promise<RecordInboundResult> {
  const db = getDb();

  const existing = await db
    .select({ id: messages.id, conversationId: messages.conversationId })
    .from(messages)
    .where(
      and(
        eq(messages.workspaceId, input.workspaceId),
        eq(messages.providerMessageId, input.providerMessageId),
      ),
    )
    .limit(1);
  if (existing[0]) {
    return {
      duplicate: true,
      conversationId: existing[0].conversationId,
      messageId: existing[0].id,
      needsHuman: false,
    };
  }

  const contact = await upsertContact(input.workspaceId, input.waId, input.profileName);
  const conversation = await findOrCreateConversation(input.workspaceId, contact.id);
  // Strictly increasing per-conversation timestamps keep message ordering
  // stable even when several rows are written within the same millisecond.
  const now = new Date(Math.max(Date.now(), (conversation.lastMessageAt?.getTime() ?? 0) + 1));
  const messageId = newId("msg");
  const isUnsupported = Boolean(input.unsupportedType);
  const body = isUnsupported
    ? `[Unsupported message type: ${input.unsupportedType}]`
    : input.body;

  try {
    await db.insert(messages).values({
      id: messageId,
      workspaceId: input.workspaceId,
      conversationId: conversation.id,
      direction: "inbound",
      role: "customer",
      body,
      status: "received",
      providerMessageId: input.providerMessageId,
      aiGenerated: false,
      createdAt: now,
      updatedAt: now,
    });
  } catch (error) {
    // Unique index race on provider_message_id: another delivery won.
    const message = error instanceof Error ? error.message : "";
    if (/UNIQUE|constraint/i.test(message)) {
      const raced = await db
        .select({ id: messages.id })
        .from(messages)
        .where(
          and(
            eq(messages.workspaceId, input.workspaceId),
            eq(messages.providerMessageId, input.providerMessageId),
          ),
        )
        .limit(1);
      return {
        duplicate: true,
        conversationId: conversation.id,
        messageId: raced[0]?.id ?? messageId,
        needsHuman: false,
      };
    }
    throw error;
  }

  await db
    .update(conversations)
    .set({
      lastMessageAt: now,
      lastMessagePreview: previewOf(body),
      unreadCount: sql`${conversations.unreadCount} + 1`,
      updatedAt: now,
    })
    .where(and(eq(conversations.id, conversation.id), eq(conversations.workspaceId, input.workspaceId)));

  if (isUnsupported) {
    await markConversationNeedsHuman({
      workspaceId: input.workspaceId,
      conversationId: conversation.id,
      reason: "unsupported_message",
    });
  }

  return {
    duplicate: false,
    conversationId: conversation.id,
    messageId,
    needsHuman: isUnsupported,
  };
}

const DELIVERY_RANK: Record<string, number> = {
  queued: 0,
  sending: 0,
  sent: 1,
  delivered: 2,
  read: 3,
};

export type DeliveryStatus = "sent" | "delivered" | "read" | "failed";

/**
 * Applies a Meta delivery receipt to an outbound message in the given
 * workspace. Statuses only move forward (sent → delivered → read); a `failed`
 * receipt is recorded with Meta's error unless the message was already read.
 * Returns true when a row was updated.
 */
export async function applyDeliveryStatus(input: {
  workspaceId: string;
  providerMessageId: string;
  status: string;
  errorCode?: string | null;
  errorMessage?: string | null;
}): Promise<boolean> {
  if (!(input.status in DELIVERY_RANK) && input.status !== "failed") return false;

  const db = getDb();
  const rows = await db
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.workspaceId, input.workspaceId),
        eq(messages.providerMessageId, input.providerMessageId),
        eq(messages.direction, "outbound"),
      ),
    )
    .limit(1);
  const row = rows[0];
  if (!row) return false;

  const now = new Date();
  if (input.status === "failed") {
    if (row.status === "read" || row.status === "failed") return false;
    await db
      .update(messages)
      .set({
        status: "failed",
        errorCode: input.errorCode ?? "WHATSAPP_DELIVERY_FAILED",
        errorMessage: (input.errorMessage ?? "Meta reported that the message failed.").slice(0, 300),
        updatedAt: now,
      })
      .where(and(eq(messages.id, row.id), eq(messages.workspaceId, input.workspaceId)));
    return true;
  }

  // A failed message is terminal: later receipts never resurrect it.
  if (row.status === "failed") return false;
  const incomingRank = DELIVERY_RANK[input.status];
  const currentRank = DELIVERY_RANK[row.status] ?? 0;
  if (incomingRank <= currentRank) return false;

  await db
    .update(messages)
    .set({
      status: input.status as DeliveryStatus,
      errorCode: null,
      errorMessage: null,
      updatedAt: now,
    })
    .where(and(eq(messages.id, row.id), eq(messages.workspaceId, input.workspaceId)));
  return true;
}

export async function getMessageRow(workspaceId: string, messageId: string): Promise<MessageRow> {
  const rows = await getDb()
    .select()
    .from(messages)
    .where(and(eq(messages.id, messageId), eq(messages.workspaceId, workspaceId)))
    .limit(1);
  if (!rows[0]) {
    throw Errors.notFound("Message not found.");
  }
  return rows[0];
}

export async function listConversations(input: {
  workspaceId: string;
  status?: "open" | "needs_human" | "resolved";
  search?: string;
  limit: number;
  offset: number;
}): Promise<{ rows: { conversation: ConversationRow; contact: ContactRow }[]; total: number }> {
  const db = getDb();
  const conditions = [eq(conversations.workspaceId, input.workspaceId)];
  if (input.status) conditions.push(eq(conversations.status, input.status));
  if (input.search) {
    const pattern = `%${input.search}%`;
    conditions.push(
      or(
        like(contacts.profileName, pattern),
        like(contacts.waId, pattern),
        like(conversations.lastMessagePreview, pattern),
      )!,
    );
  }
  const where = and(...conditions);

  const [rows, totalRows] = await Promise.all([
    db
      .select({ conversation: conversations, contact: contacts })
      .from(conversations)
      .innerJoin(contacts, eq(conversations.contactId, contacts.id))
      .where(where)
      .orderBy(desc(conversations.lastMessageAt), desc(conversations.createdAt))
      .limit(input.limit)
      .offset(input.offset),
    db
      .select({ value: count() })
      .from(conversations)
      .innerJoin(contacts, eq(conversations.contactId, contacts.id))
      .where(where),
  ]);

  return { rows, total: Number(totalRows[0]?.value ?? 0) };
}

export async function listMessagesForConversation(input: {
  workspaceId: string;
  conversationId: string;
  limit: number;
  before?: string;
}): Promise<MessageRow[]> {
  await findConversation(input.workspaceId, input.conversationId);
  const db = getDb();
  const conditions = [
    eq(messages.workspaceId, input.workspaceId),
    eq(messages.conversationId, input.conversationId),
  ];

  if (input.before) {
    const beforeRows = await db
      .select()
      .from(messages)
      .where(
        and(
          eq(messages.id, input.before),
          eq(messages.workspaceId, input.workspaceId),
          eq(messages.conversationId, input.conversationId),
        ),
      )
      .limit(1);
    const cursor = beforeRows[0];
    if (!cursor) {
      throw Errors.notFound("Message cursor not found in this conversation.");
    }
    conditions.push(
      or(
        lt(messages.createdAt, cursor.createdAt),
        and(eq(messages.createdAt, cursor.createdAt), lt(messages.id, cursor.id)),
      )!,
    );
  }

  const rows = await db
    .select()
    .from(messages)
    .where(and(...conditions))
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(input.limit);
  return rows.reverse();
}

export async function updateConversation(input: {
  workspaceId: string;
  conversationId: string;
  userId: string;
  status?: "open" | "needs_human" | "resolved";
  aiEnabled?: boolean;
}): Promise<ConversationRow> {
  const db = getDb();
  const { conversation } = await findConversation(input.workspaceId, input.conversationId);
  const updates: Partial<typeof conversations.$inferInsert> = { updatedAt: new Date() };
  const changed: string[] = [];

  if (input.status !== undefined && input.status !== conversation.status) {
    updates.status = input.status;
    changed.push("status");
  }

  if (input.aiEnabled !== undefined && input.aiEnabled !== conversation.aiEnabled) {
    if (input.aiEnabled) {
      const { workspaceHasWhatsAppConnection, getAgentConfigRow } = await import("@/lib/agent/service");
      if (!(await workspaceHasWhatsAppConnection(input.workspaceId))) {
        throw Errors.conflict(
          "WHATSAPP_NOT_CONNECTED",
          "Connect a WhatsApp Business number before enabling AI replies.",
        );
      }
      const agent = await getAgentConfigRow(input.workspaceId);
      if (!agent.enabled) {
        throw Errors.conflict(
          "AGENT_NOT_CONFIGURED",
          "Activate your agent before enabling AI replies.",
        );
      }
      updates.handoffReason = null;
    }
    updates.aiEnabled = input.aiEnabled;
    changed.push("aiEnabled");
  }

  if (changed.length > 0) {
    await db
      .update(conversations)
      .set(updates)
      .where(and(eq(conversations.id, conversation.id), eq(conversations.workspaceId, input.workspaceId)));
    await recordAudit({
      workspaceId: input.workspaceId,
      actorUserId: input.userId,
      action: "conversation.updated",
      targetType: "conversation",
      targetId: conversation.id,
      metadata: { changed },
    });
  }

  const refreshed = await findConversation(input.workspaceId, input.conversationId);
  return refreshed.conversation;
}

export async function markConversationRead(workspaceId: string, conversationId: string): Promise<ConversationRow> {
  const db = getDb();
  await findConversation(workspaceId, conversationId);
  await db
    .update(conversations)
    .set({ unreadCount: 0, updatedAt: new Date() })
    .where(and(eq(conversations.id, conversationId), eq(conversations.workspaceId, workspaceId)));
  const refreshed = await findConversation(workspaceId, conversationId);
  return refreshed.conversation;
}

/**
 * Sends a human (dashboard) WhatsApp reply. The row is stored before the send
 * attempt and finished as `sent` only when Meta returns a message id, or
 * `failed` with the provider's error. Human replies pause AI for the chat.
 */
export async function sendHumanReply(input: {
  workspaceId: string;
  conversationId: string;
  userId: string;
  body: string;
}): Promise<MessageRow> {
  const db = getDb();
  const { conversation, contact } = await findConversation(input.workspaceId, input.conversationId);
  const connection = await getActiveConnection(input.workspaceId);
  if (!connection) {
    throw Errors.conflict(
      "WHATSAPP_NOT_CONNECTED",
      "Connect a WhatsApp Business number before sending messages.",
    );
  }

  let accessToken: string;
  try {
    accessToken = decryptSecret(connection.accessTokenCiphertext);
  } catch {
    throw Errors.conflict(
      "WHATSAPP_NOT_CONNECTED",
      "The stored WhatsApp connection could not be used. Reconnect the number.",
    );
  }

  const now = new Date(Math.max(Date.now(), (conversation.lastMessageAt?.getTime() ?? 0) + 1));
  const messageId = newId("msg");
  await db.insert(messages).values({
    id: messageId,
    workspaceId: input.workspaceId,
    conversationId: conversation.id,
    direction: "outbound",
    role: "human",
    body: input.body,
    status: "sending",
    aiGenerated: false,
    senderUserId: input.userId,
    createdAt: now,
    updatedAt: now,
  });
  // A human reply is a takeover: pause AI for this chat whether or not the
  // send succeeds, so the agent never talks over the person.
  if (conversation.aiEnabled) {
    await db
      .update(conversations)
      .set({ aiEnabled: false, updatedAt: new Date() })
      .where(and(eq(conversations.id, conversation.id), eq(conversations.workspaceId, input.workspaceId)));
  }

  try {
    const sent = await sendWhatsAppText({
      phoneNumberId: connection.phoneNumberId,
      accessToken,
      to: contact.waId,
      body: input.body,
    });
    await db
      .update(messages)
      .set({ status: "sent", providerMessageId: sent.providerMessageId, updatedAt: new Date() })
      .where(and(eq(messages.id, messageId), eq(messages.workspaceId, input.workspaceId)));
    await touchConversationOutbound({
      workspaceId: input.workspaceId,
      conversationId: conversation.id,
      body: input.body,
      when: now,
    });
    await recordAudit({
      workspaceId: input.workspaceId,
      actorUserId: input.userId,
      action: "message.sent_human",
      targetType: "message",
      targetId: messageId,
    });
    return getMessageRow(input.workspaceId, messageId);
  } catch (error) {
    const safeMessage =
      error instanceof WhatsAppApiError
        ? error.message
        : "The message could not be sent to WhatsApp.";
    await db
      .update(messages)
      .set({
        status: "failed",
        errorCode: "WHATSAPP_SEND_FAILED",
        errorMessage: safeMessage.slice(0, 300),
        updatedAt: new Date(),
      })
      .where(and(eq(messages.id, messageId), eq(messages.workspaceId, input.workspaceId)));
    throw Errors.badGateway("WHATSAPP_SEND_FAILED", safeMessage, { messageId });
  }
}

/**
 * Splits a long AI reply into WhatsApp-sized parts (≤ maxLength), preferring
 * paragraph, then sentence, then word boundaries.
 */
export function splitWhatsAppText(text: string, maxLength = 4000): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (trimmed.length <= maxLength) return [trimmed];

  const parts: string[] = [];
  let remaining = trimmed;
  while (remaining.length > maxLength) {
    const window = remaining.slice(0, maxLength);
    let cut = window.lastIndexOf("\n\n");
    if (cut < maxLength * 0.5) cut = Math.max(window.lastIndexOf(". "), window.lastIndexOf("! "), window.lastIndexOf("? "));
    if (cut < maxLength * 0.5) cut = window.lastIndexOf(" ");
    if (cut <= 0) cut = maxLength;
    else cut += 1;
    const part = remaining.slice(0, cut).trim();
    if (part) parts.push(part);
    remaining = remaining.slice(cut).trim();
  }
  if (remaining) parts.push(remaining);
  return parts;
}

export async function listConversationMessageRows(
  workspaceId: string,
  conversationId: string,
  limit = 100,
): Promise<MessageRow[]> {
  const db = getDb();
  const rows = await db
    .select()
    .from(messages)
    .where(and(eq(messages.workspaceId, workspaceId), eq(messages.conversationId, conversationId)))
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(limit);
  return rows.reverse();
}
