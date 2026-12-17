import { getDb } from "@/lib/db/client";
import { auditLogs } from "@/lib/db/schema";
import { newId } from "@/lib/ids";

export type AuditEntry = {
  workspaceId?: string | null;
  actorUserId?: string | null;
  actorType?: "user" | "system" | "webhook";
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  metadata?: Record<string, unknown>;
};

/**
 * Best-effort audit trail. Audit failures never break the user's request;
 * they are logged server-side instead. Metadata must never contain secrets.
 */
export async function recordAudit(entry: AuditEntry): Promise<void> {
  try {
    await getDb()
      .insert(auditLogs)
      .values({
        id: newId("aud"),
        workspaceId: entry.workspaceId ?? null,
        actorUserId: entry.actorUserId ?? null,
        actorType: entry.actorType ?? "user",
        action: entry.action,
        targetType: entry.targetType ?? null,
        targetId: entry.targetId ?? null,
        metadata: entry.metadata ? JSON.stringify(entry.metadata) : null,
      });
  } catch (error) {
    console.error("[cortex] Failed to write audit log:", error);
  }
}
