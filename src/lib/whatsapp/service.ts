import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { agentConfigs } from "@/lib/db/schema";
import {
  getEncryptionKeyValue,
  getMetaConfig,
  getWhatsAppPlatformStatus,
  type PlatformStatus,
} from "@/lib/config";
import { AppError, Errors } from "@/lib/api/errors";
import { recordAudit } from "@/lib/audit";
import {
  WhatsAppApiError,
  exchangeEmbeddedSignupCode,
  getWabaPhoneNumbers,
  subscribeAppToWaba,
} from "./client";
import {
  deleteConnectionByWorkspace,
  getConnectionRow,
  saveConnection,
  serializeConnection,
  type ConnectionDto,
} from "./connection";

export type WhatsAppState = {
  platform: PlatformStatus;
  connection: ConnectionDto | null;
};

export async function getWhatsAppState(workspaceId: string): Promise<WhatsAppState> {
  const row = await getConnectionRow(workspaceId);
  return {
    platform: getWhatsAppPlatformStatus(),
    connection: row ? serializeConnection(row) : null,
  };
}

/**
 * Completes Meta Embedded Signup: exchanges the one-time code server-side,
 * verifies that the chosen phone number belongs to the authorised WABA,
 * subscribes the app to webhooks, and stores the token encrypted. Nothing is
 * saved if any step fails.
 */
export async function connectWorkspaceWhatsApp(input: {
  workspaceId: string;
  userId: string;
  code: string;
  wabaId: string;
  phoneNumberId: string;
}): Promise<WhatsAppState> {
  const meta = getMetaConfig();
  const missing: string[] = [];
  if (!meta.appId) missing.push("META_APP_ID");
  if (!meta.appSecret) missing.push("META_APP_SECRET");
  if (!getEncryptionKeyValue()) missing.push("ENCRYPTION_KEY");
  if (missing.length > 0) {
    throw Errors.serviceUnavailable(
      "META_NOT_CONFIGURED",
      "WhatsApp Embedded Signup is not configured on the server.",
      { missing },
    );
  }

  try {
    const { accessToken } = await exchangeEmbeddedSignupCode(input.code);
    const phoneNumbers = await getWabaPhoneNumbers({ wabaId: input.wabaId, accessToken });
    const match = phoneNumbers.find((phone) => phone.id === input.phoneNumberId);
    if (!match) {
      throw new WhatsAppApiError(
        400,
        null,
        "The selected phone number was not found in the authorised WhatsApp Business account.",
      );
    }
    await subscribeAppToWaba({ wabaId: input.wabaId, accessToken });
    const saved = await saveConnection({
      workspaceId: input.workspaceId,
      userId: input.userId,
      wabaId: input.wabaId,
      phoneNumberId: input.phoneNumberId,
      displayPhoneNumber: match.displayPhoneNumber,
      verifiedName: match.verifiedName,
      accessToken,
    });
    await recordAudit({
      workspaceId: input.workspaceId,
      actorUserId: input.userId,
      action: "whatsapp.connected",
      targetType: "whatsapp_connection",
      targetId: input.phoneNumberId,
      metadata: { wabaId: input.wabaId },
    });
    return {
      platform: getWhatsAppPlatformStatus(),
      connection: serializeConnection(saved),
    };
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (error instanceof WhatsAppApiError) {
      throw Errors.badGateway(
        "META_CONNECT_FAILED",
        `Meta rejected the WhatsApp connection: ${error.message}`,
      );
    }
    throw error;
  }
}

/**
 * Removes stored credentials and pauses the agent (an active agent cannot
 * exist without a channel). Returns the resulting state.
 */
export async function disconnectWorkspaceWhatsApp(input: {
  workspaceId: string;
  userId: string;
}): Promise<WhatsAppState> {
  const db = getDb();
  await deleteConnectionByWorkspace(input.workspaceId);
  await db
    .update(agentConfigs)
    .set({ enabled: false, updatedAt: new Date(), updatedBy: input.userId })
    .where(eq(agentConfigs.workspaceId, input.workspaceId));
  await recordAudit({
    workspaceId: input.workspaceId,
    actorUserId: input.userId,
    action: "whatsapp.disconnected",
    targetType: "whatsapp_connection",
    targetId: input.workspaceId,
  });
  return { platform: getWhatsAppPlatformStatus(), connection: null };
}
