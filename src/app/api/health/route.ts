import { sql } from "drizzle-orm";
import { route } from "@/lib/api/handler";
import { json } from "@/lib/api/response";
import { getWhatsAppPlatformStatus, isAiConfigured } from "@/lib/config";
import { getDb } from "@/lib/db/client";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Public readiness probe. Reports configuration flags, never secret values. */
export const GET = route(async () => {
  let databaseOk = true;
  try {
    await getDb().get(sql`select 1`);
  } catch (error) {
    databaseOk = false;
    console.error("[cortex] Health check database error:", error instanceof Error ? error.message : error);
  }

  const platform = getWhatsAppPlatformStatus();
  const body = {
    status: databaseOk ? "ok" : "error",
    database: databaseOk ? "ok" : "error",
    aiConfigured: isAiConfigured(),
    whatsapp: {
      configured: platform.configured,
      embeddedSignupReady: platform.embeddedSignupReady,
      webhookVerificationReady: platform.webhookVerificationReady,
    },
    timestamp: new Date().toISOString(),
  };

  return json(body, { status: databaseOk ? 200 : 503 });
});
