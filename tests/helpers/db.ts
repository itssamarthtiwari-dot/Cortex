import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";

// Children before parents so deletion works with or without FK cascades.
const TABLES_IN_DELETE_ORDER = [
  "ai_usage",
  "messages",
  "conversations",
  "contacts",
  "knowledge_chunks",
  "knowledge_sources",
  "jobs",
  "webhook_events",
  "audit_logs",
  "whatsapp_connections",
  "agent_configs",
  "workspace_members",
  "workspaces",
  "sessions",
  "users",
];

export async function resetDatabase(): Promise<void> {
  const db = getDb();
  for (const table of TABLES_IN_DELETE_ORDER) {
    await db.run(sql.raw(`DELETE FROM "${table}"`));
  }
}
