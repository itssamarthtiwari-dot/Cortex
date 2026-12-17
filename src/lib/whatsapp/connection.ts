import { and, eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { whatsappConnections, type WhatsappConnectionRow } from "@/lib/db/schema";
import { Errors } from "@/lib/api/errors";
import { newId } from "@/lib/ids";
import { encryptSecret } from "@/lib/security/crypto";

export type ConnectionDto = {
  status: "connected" | "disconnected" | "error";
  displayPhoneNumber: string | null;
  verifiedName: string | null;
  wabaId: string;
  phoneNumberId: string;
  connectedAt: string;
  lastError: string | null;
};

/** Public view of a connection. Never includes the access token. */
export function serializeConnection(row: WhatsappConnectionRow): ConnectionDto {
  return {
    status: row.status,
    displayPhoneNumber: row.displayPhoneNumber,
    verifiedName: row.verifiedName,
    wabaId: row.wabaId,
    phoneNumberId: row.phoneNumberId,
    connectedAt: row.connectedAt.toISOString(),
    lastError: row.lastError,
  };
}

export async function getConnectionRow(workspaceId: string): Promise<WhatsappConnectionRow | null> {
  const rows = await getDb()
    .select()
    .from(whatsappConnections)
    .where(eq(whatsappConnections.workspaceId, workspaceId))
    .limit(1);
  return rows[0] ?? null;
}

export async function getConnectionByPhoneNumberId(
  phoneNumberId: string,
): Promise<WhatsappConnectionRow | null> {
  const rows = await getDb()
    .select()
    .from(whatsappConnections)
    .where(eq(whatsappConnections.phoneNumberId, phoneNumberId))
    .limit(1);
  return rows[0] ?? null;
}

export async function saveConnection(input: {
  workspaceId: string;
  userId: string;
  wabaId: string;
  phoneNumberId: string;
  displayPhoneNumber: string | null;
  verifiedName: string | null;
  accessToken: string;
}): Promise<WhatsappConnectionRow> {
  // Encrypt first: throws 503 ENCRYPTION_NOT_CONFIGURED if the key is missing.
  const accessTokenCiphertext = encryptSecret(input.accessToken);
  const db = getDb();
  const now = new Date();

  const conflict = Errors.conflict(
    "PHONE_NUMBER_ALREADY_CONNECTED",
    "This WhatsApp number is already connected to another workspace.",
  );

  const ownedByOther = await db
    .select({ workspaceId: whatsappConnections.workspaceId })
    .from(whatsappConnections)
    .where(eq(whatsappConnections.phoneNumberId, input.phoneNumberId))
    .limit(1);
  if (ownedByOther[0] && ownedByOther[0].workspaceId !== input.workspaceId) {
    throw conflict;
  }

  const existing = await getConnectionRow(input.workspaceId);
  try {
    if (existing) {
      await db
        .update(whatsappConnections)
        .set({
          wabaId: input.wabaId,
          phoneNumberId: input.phoneNumberId,
          displayPhoneNumber: input.displayPhoneNumber,
          verifiedName: input.verifiedName,
          accessTokenCiphertext,
          status: "connected",
          lastError: null,
          connectedAt: now,
          connectedBy: input.userId,
          updatedAt: now,
        })
        .where(eq(whatsappConnections.workspaceId, input.workspaceId));
    } else {
      await db.insert(whatsappConnections).values({
        id: newId("wac"),
        workspaceId: input.workspaceId,
        wabaId: input.wabaId,
        phoneNumberId: input.phoneNumberId,
        displayPhoneNumber: input.displayPhoneNumber,
        verifiedName: input.verifiedName,
        accessTokenCiphertext,
        status: "connected",
        connectedAt: now,
        connectedBy: input.userId,
        createdAt: now,
        updatedAt: now,
      });
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (/UNIQUE|constraint/i.test(message)) {
      // Could be the unique workspace index (handled above) or a concurrent
      // phone-number claim. Distinguish by re-checking ownership.
      const owner = await db
        .select({ workspaceId: whatsappConnections.workspaceId })
        .from(whatsappConnections)
        .where(eq(whatsappConnections.phoneNumberId, input.phoneNumberId))
        .limit(1);
      if (owner[0] && owner[0].workspaceId !== input.workspaceId) throw conflict;
    }
    throw error;
  }

  const saved = await getConnectionRow(input.workspaceId);
  if (!saved) {
    throw new Error("WhatsApp connection could not be saved.");
  }
  return saved;
}

export async function deleteConnectionByWorkspace(workspaceId: string): Promise<void> {
  await getDb().delete(whatsappConnections).where(eq(whatsappConnections.workspaceId, workspaceId));
}

export async function getActiveConnection(workspaceId: string): Promise<WhatsappConnectionRow | null> {
  const rows = await getDb()
    .select()
    .from(whatsappConnections)
    .where(and(eq(whatsappConnections.workspaceId, workspaceId), eq(whatsappConnections.status, "connected")))
    .limit(1);
  return rows[0] ?? null;
}
