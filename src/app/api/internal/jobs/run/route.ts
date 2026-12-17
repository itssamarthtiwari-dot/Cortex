import { z } from "zod";
import { route } from "@/lib/api/handler";
import { readQuery } from "@/lib/api/validation";
import { json } from "@/lib/api/response";
import { Errors } from "@/lib/api/errors";
import { getCronSecret } from "@/lib/config";
import { timingSafeEqualString } from "@/lib/security/crypto";
import { runJobs } from "@/lib/jobs/runner";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function assertCronAuth(req: Request): void {
  const secret = getCronSecret();
  if (!secret) {
    throw Errors.serviceUnavailable(
      "CRON_NOT_CONFIGURED",
      "CRON_SECRET is not configured on the server.",
    );
  }
  const authorization = req.headers.get("authorization") ?? "";
  const bearer = authorization.toLowerCase().startsWith("bearer ")
    ? authorization.slice(7).trim()
    : null;
  const provided = req.headers.get("x-cron-secret")?.trim() || bearer;
  if (!provided || !timingSafeEqualString(provided, secret)) {
    throw Errors.unauthenticated("Invalid or missing cron secret.");
  }
}

const querySchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

/**
 * Runs due queued jobs (retries / backlog draining). Protected by CRON_SECRET,
 * not by a user session. Vercel Cron issues GET requests; POST is also allowed.
 */
const handler = route(async (req) => {
  assertCronAuth(req);
  const { limit } = readQuery(req, querySchema);
  const result = await runJobs({ limit });
  return json(result);
});

export const GET = handler;
export const POST = handler;
