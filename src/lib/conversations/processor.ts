import { and, desc, eq, gte } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { contacts, conversations, messages, type MessageRow } from "@/lib/db/schema";
import { isAiConfigured } from "@/lib/config";
import { AppError } from "@/lib/api/errors";
import { parseKeywordList } from "@/lib/api/serializers";
import { getAgentConfigRow } from "@/lib/agent/service";
import { buildSystemPrompt } from "@/lib/agent/prompt";
import { retrieveChunks } from "@/lib/knowledge/retrieval";
import {
  createChatCompletion,
  recordAiUsage,
  type AiResult,
  type ChatMessage,
} from "@/lib/ai/provider";
import { decryptSecret } from "@/lib/security/crypto";
import { WhatsAppApiError, sendWhatsAppText } from "@/lib/whatsapp/client";
import { getActiveConnection } from "@/lib/whatsapp/connection";
import { newId } from "@/lib/ids";
import {
  markConversationNeedsHuman,
  splitWhatsAppText,
  touchConversationOutbound,
} from "./service";

export type InboundJobPayload = {
  workspaceId: string;
  conversationId: string;
  messageId: string;
};

export type InboundJobResult = {
  retry: boolean;
  note?: string;
};

function matchesHandoffKeyword(body: string, keywords: string[]): boolean {
  const lowered = body.toLowerCase();
  return keywords.some((keyword) => {
    const trimmed = keyword.trim().toLowerCase();
    return trimmed.length > 0 && lowered.includes(trimmed);
  });
}

async function handoff(
  payload: InboundJobPayload,
  reason: string,
  detail?: string,
): Promise<InboundJobResult> {
  await markConversationNeedsHuman({
    workspaceId: payload.workspaceId,
    conversationId: payload.conversationId,
    reason,
  });
  if (detail) {
    console.warn(
      `[cortex] Conversation ${payload.conversationId} handed to human (${reason}): ${detail}`,
    );
  }
  return { retry: false };
}

/**
 * Processes one stored inbound message: decides whether AI should reply,
 * generates a grounded reply (never fabricated on failure), sends it through
 * the workspace's WhatsApp connection and records the real send status.
 *
 * Every failure path ends in a human handoff with a concrete reason. The
 * function never creates an assistant message unless the AI provider returned
 * one, and never marks an outbound message as delivered/read (only Meta's
 * webhook can do that).
 */
export async function processInboundMessageJob(
  payload: InboundJobPayload,
): Promise<InboundJobResult> {
  const db = getDb();
  const { workspaceId, conversationId, messageId } = payload;

  const [message] = await db
    .select()
    .from(messages)
    .where(and(eq(messages.id, messageId), eq(messages.workspaceId, workspaceId)))
    .limit(1);
  if (!message || message.direction !== "inbound") return { retry: false };

  const [conversation] = await db
    .select()
    .from(conversations)
    .where(and(eq(conversations.id, conversationId), eq(conversations.workspaceId, workspaceId)))
    .limit(1);
  if (!conversation) return { retry: false };

  // Paused for human takeover, resolved, or a retry after a reply exists.
  if (!conversation.aiEnabled || conversation.status === "resolved") return { retry: false };
  const alreadyReplied = await db
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.workspaceId, workspaceId),
        eq(messages.conversationId, conversationId),
        eq(messages.direction, "outbound"),
        eq(messages.role, "assistant"),
        gte(messages.createdAt, message.createdAt),
      ),
    )
    .limit(1);
  if (alreadyReplied[0]) return { retry: false };

  const agent = await getAgentConfigRow(workspaceId);
  if (!agent.enabled) return { retry: false };

  const keywords = parseKeywordList(agent.handoffKeywords);
  if (agent.handoffEnabled && matchesHandoffKeyword(message.body, keywords)) {
    return handoff(payload, "handoff_keyword");
  }

  if (!isAiConfigured()) {
    return handoff(payload, "ai_not_configured");
  }

  // Conversation history (most recent messages, oldest first) + grounded prompt.
  const historyRows = await db
    .select()
    .from(messages)
    .where(and(eq(messages.workspaceId, workspaceId), eq(messages.conversationId, conversationId)))
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(12);
  const history = historyRows.reverse();

  const knowledge = await retrieveChunks(workspaceId, message.body, 4);
  const chatMessages: ChatMessage[] = [
    { role: "system", content: buildSystemPrompt({ agent, knowledge }) },
  ];
  for (const row of history) {
    if (row.direction === "outbound" && row.status === "failed") continue;
    const content = row.body.trim().slice(0, 2000);
    if (!content) continue;
    if (row.role === "customer") chatMessages.push({ role: "user", content });
    else if (row.role === "assistant" || row.role === "human") {
      chatMessages.push({ role: "assistant", content });
    }
  }

  let aiResult: AiResult;
  try {
    aiResult = await createChatCompletion(chatMessages);
  } catch (error) {
    const detail =
      error instanceof AppError ? `${error.code}: ${error.message}` : "unexpected provider error";
    return handoff(payload, "ai_error", detail);
  }

  await recordAiUsage({
    workspaceId,
    conversationId,
    result: aiResult,
  });

  const connection = await getActiveConnection(workspaceId);
  if (!connection) {
    return handoff(payload, "whatsapp_unavailable", "No active WhatsApp connection.");
  }
  let accessToken: string;
  try {
    accessToken = decryptSecret(connection.accessTokenCiphertext);
  } catch {
    return handoff(payload, "whatsapp_unavailable", "Stored WhatsApp token could not be decrypted.");
  }

  const [contact] = await db
    .select()
    .from(contacts)
    .where(and(eq(contacts.id, conversation.contactId), eq(contacts.workspaceId, workspaceId)))
    .limit(1);
  if (!contact) return { retry: false };

  const parts = splitWhatsAppText(aiResult.content);
  const baseTime = Math.max(Date.now(), message.createdAt.getTime() + 1);
  for (let partIndex = 0; partIndex < parts.length; partIndex += 1) {
    const part = parts[partIndex];
    const now = new Date(baseTime + partIndex);
    const outboundId = newId("msg");
    await db.insert(messages).values({
      id: outboundId,
      workspaceId,
      conversationId,
      direction: "outbound",
      role: "assistant",
      body: part,
      status: "queued",
      aiGenerated: true,
      createdAt: now,
      updatedAt: now,
    });

    try {
      const sent = await sendWhatsAppText({
        phoneNumberId: connection.phoneNumberId,
        accessToken,
        to: contact.waId,
        body: part,
      });
      // "sent" = accepted by the Cloud API. delivered/read come only from
      // Meta's status webhooks.
      await db
        .update(messages)
        .set({ status: "sent", providerMessageId: sent.providerMessageId, updatedAt: new Date() })
        .where(and(eq(messages.id, outboundId), eq(messages.workspaceId, workspaceId)));
      await touchConversationOutbound({ workspaceId, conversationId, body: part, when: now });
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
        .where(and(eq(messages.id, outboundId), eq(messages.workspaceId, workspaceId)));
      return handoff(payload, "whatsapp_send_failed", safeMessage);
    }
  }

  return { retry: false };
}

// Re-export for tests that want to construct history fixtures.
export type { MessageRow };
