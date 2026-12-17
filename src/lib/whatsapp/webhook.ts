import { createHmac } from "node:crypto";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getMetaConfig } from "@/lib/config";
import { AppError, Errors } from "@/lib/api/errors";
import { timingSafeEqualString } from "@/lib/security/crypto";
import { getDb } from "@/lib/db/client";
import { webhookEvents } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { recordAudit } from "@/lib/audit";
import { applyDeliveryStatus, recordInboundMessage } from "@/lib/conversations/service";
import { enqueueJob } from "@/lib/jobs/queue";
import { runJobs } from "@/lib/jobs/runner";
import { getConnectionByPhoneNumberId } from "./connection";

const messageSchema = z.looseObject({
  from: z.string(),
  id: z.string(),
  timestamp: z.string().optional(),
  type: z.string().optional(),
  text: z.looseObject({ body: z.string().optional() }).optional(),
});

const statusSchema = z.looseObject({
  id: z.string(),
  status: z.string(),
  timestamp: z.string().optional(),
  recipient_id: z.string().optional(),
  errors: z
    .array(
      z.looseObject({
        code: z.union([z.number(), z.string()]).optional(),
        title: z.string().optional(),
        message: z.string().optional(),
      }),
    )
    .optional(),
});

const contactSchema = z.looseObject({
  wa_id: z.string(),
  profile: z.looseObject({ name: z.string().optional() }).optional(),
});

const changeValueSchema = z.looseObject({
  messaging_product: z.string().optional(),
  metadata: z
    .looseObject({ phone_number_id: z.string().optional(), display_phone_number: z.string().optional() })
    .optional(),
  contacts: z.array(contactSchema).optional(),
  messages: z.array(messageSchema).optional(),
  statuses: z.array(statusSchema).optional(),
});

const webhookSchema = z.looseObject({
  object: z.string().optional(),
  entry: z
    .array(
      z.looseObject({
        id: z.string().optional(),
        changes: z
          .array(z.looseObject({ field: z.string().optional(), value: changeValueSchema }))
          .optional(),
      }),
    )
    .optional(),
});

export type ParsedMessage = z.infer<typeof messageSchema>;
export type ParsedStatus = z.infer<typeof statusSchema>;

export type ParsedChange = {
  field: string;
  phoneNumberId: string | null;
  messages: ParsedMessage[];
  statuses: ParsedStatus[];
  contactNames: Map<string, string>;
};

export function computeWebhookSignature(rawBody: Buffer | string, appSecret: string): string {
  return `sha256=${createHmac("sha256", appSecret).update(rawBody).digest("hex")}`;
}

/** Constant-time verification of Meta's X-Hub-Signature-256 header. */
export function verifyWebhookSignature(
  rawBody: Buffer,
  signatureHeader: string | null,
  appSecret: string,
): boolean {
  if (!signatureHeader || !appSecret) return false;
  const expected = computeWebhookSignature(rawBody, appSecret);
  return timingSafeEqualString(signatureHeader.trim().toLowerCase(), expected);
}

export function parseWhatsAppWebhook(payload: unknown): { changes: ParsedChange[] } {
  const parsed = webhookSchema.safeParse(payload);
  if (!parsed.success) return { changes: [] };

  const changes: ParsedChange[] = [];
  for (const entry of parsed.data.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const value = change.value;
      const contactNames = new Map<string, string>();
      for (const contact of value.contacts ?? []) {
        if (contact.profile?.name) contactNames.set(contact.wa_id, contact.profile.name);
      }
      changes.push({
        field: change.field ?? "unknown",
        phoneNumberId: value.metadata?.phone_number_id ?? null,
        messages: value.messages ?? [],
        statuses: value.statuses ?? [],
        contactNames,
      });
    }
  }
  return { changes };
}

/**
 * Processes a verified WhatsApp webhook delivery.
 *
 * - Signature is verified against the raw body with META_APP_SECRET.
 * - Every change is logged in `webhook_events` (including ignored unknown
 *   phone numbers).
 * - Inbound messages are deduplicated by Meta's message id; text messages are
 *   stored and queued for AI processing, non-text messages are handed to a
 *   human. Status receipts only update the matching outbound message inside
 *   the owning workspace.
 * - Queued AI jobs are run inline; a failure never turns into a fabricated
 *   reply (the job runner handles handoff/retry).
 */
export async function handleWhatsAppWebhook(
  rawBody: Buffer,
  signatureHeader: string | null,
): Promise<{ received: true }> {
  const meta = getMetaConfig();
  if (!meta.appSecret) {
    throw Errors.serviceUnavailable(
      "WEBHOOK_NOT_CONFIGURED",
      "WhatsApp webhooks are not configured on the server.",
    );
  }
  if (!verifyWebhookSignature(rawBody, signatureHeader, meta.appSecret)) {
    throw new AppError(401, "SIGNATURE_INVALID", "Webhook signature verification failed.");
  }

  const rawText = rawBody.toString("utf8");
  let payload: unknown;
  try {
    payload = JSON.parse(rawText);
  } catch {
    throw Errors.invalidJson();
  }

  const db = getDb();
  const { changes } = parseWhatsAppWebhook(payload);
  const affectedWorkspaces = new Set<string>();
  let hadFailures = false;

  for (const change of changes) {
    const eventId = newId("whe");
    const connection = change.phoneNumberId
      ? await getConnectionByPhoneNumberId(change.phoneNumberId)
      : null;
    const providerEventId = change.messages[0]?.id ?? change.statuses[0]?.id ?? null;
    const eventType =
      change.messages.length > 0 ? "messages" : change.statuses.length > 0 ? "statuses" : "unknown";
    const receivedAt = new Date();

    if (!connection) {
      await db.insert(webhookEvents).values({
        id: eventId,
        workspaceId: null,
        provider: "whatsapp",
        eventType,
        providerEventId,
        payload: rawText.slice(0, 100_000),
        signatureValid: true,
        status: "ignored",
        errorMessage: change.phoneNumberId
          ? `No workspace connection for phone_number_id ${change.phoneNumberId}.`
          : "Webhook change is missing metadata.phone_number_id.",
        receivedAt,
        processedAt: receivedAt,
      });
      continue;
    }

    const workspaceId = connection.workspaceId;
    await db.insert(webhookEvents).values({
      id: eventId,
      workspaceId,
      provider: "whatsapp",
      eventType,
      providerEventId,
      payload: rawText.slice(0, 100_000),
      signatureValid: true,
      status: "received",
      receivedAt,
    });

    const errors: string[] = [];
    try {
      for (const message of change.messages) {
        const profileName = change.contactNames.get(message.from) ?? null;
        const textBody = message.text?.body?.trim() ?? "";
        const isText = (message.type ?? "text") === "text" && textBody.length > 0;

        if (!isText) {
          const result = await recordInboundMessage({
            workspaceId,
            waId: message.from,
            profileName,
            providerMessageId: message.id,
            body: "",
            unsupportedType: message.type || "unknown",
          });
          if (result.needsHuman && !result.duplicate) {
            await recordAudit({
              workspaceId,
              actorType: "webhook",
              action: "conversation.needs_human",
              targetType: "conversation",
              targetId: result.conversationId,
              metadata: { reason: "unsupported_message" },
            });
          }
          continue;
        }

        const result = await recordInboundMessage({
          workspaceId,
          waId: message.from,
          profileName,
          providerMessageId: message.id,
          body: textBody,
        });
        if (!result.duplicate && !result.needsHuman) {
          await enqueueJob({
            workspaceId,
            type: "process_inbound_message",
            payload: {
              workspaceId,
              conversationId: result.conversationId,
              messageId: result.messageId,
            },
          });
          affectedWorkspaces.add(workspaceId);
        }
      }

      for (const status of change.statuses) {
        const firstError = status.errors?.[0];
        await applyDeliveryStatus({
          workspaceId,
          providerMessageId: status.id,
          status: status.status,
          errorCode: firstError?.code !== undefined ? String(firstError.code) : null,
          errorMessage: firstError?.title ?? firstError?.message ?? null,
        });
      }
    } catch (error) {
      hadFailures = true;
      errors.push(error instanceof Error ? error.message.slice(0, 300) : "Processing failed.");
      console.error("[cortex] Webhook processing error:", error instanceof Error ? error.message : error);
    }

    await db
      .update(webhookEvents)
      .set({
        status: errors.length > 0 ? "failed" : "processed",
        errorMessage: errors.length > 0 ? errors.join("; ") : null,
        processedAt: new Date(),
      })
      .where(eq(webhookEvents.id, eventId));
  }

  // Run the AI reply jobs now. Any failure inside the runner is contained
  // (handoff or retry) and never thrown back into the webhook.
  for (const workspaceId of affectedWorkspaces) {
    try {
      await runJobs({ workspaceId, type: "process_inbound_message", limit: 10 });
    } catch (error) {
      console.error(
        `[cortex] Inline job run failed for workspace ${workspaceId}:`,
        error instanceof Error ? error.message : error,
      );
    }
  }

  if (hadFailures) {
    // Non-2xx asks Meta to retry; message-id deduplication keeps retries safe.
    throw new AppError(500, "WEBHOOK_PROCESSING_FAILED", "The webhook could not be fully processed.");
  }
  return { received: true };
}
