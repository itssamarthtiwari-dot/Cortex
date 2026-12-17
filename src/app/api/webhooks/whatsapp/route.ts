import { route } from "@/lib/api/handler";
import { json, textResponse } from "@/lib/api/response";
import { AppError, Errors } from "@/lib/api/errors";
import { getMetaConfig } from "@/lib/config";
import { timingSafeEqualString } from "@/lib/security/crypto";
import { handleWhatsAppWebhook } from "@/lib/whatsapp/webhook";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Meta webhook verification handshake. */
export const GET = route(async (req) => {
  const meta = getMetaConfig();
  if (!meta.verifyToken) {
    throw Errors.serviceUnavailable(
      "WEBHOOK_NOT_CONFIGURED",
      "WhatsApp webhooks are not configured on the server.",
    );
  }
  const params = new URL(req.url).searchParams;
  const mode = params.get("hub.mode");
  const token = params.get("hub.verify_token");
  const challenge = params.get("hub.challenge");

  if (
    mode === "subscribe" &&
    token &&
    typeof challenge === "string" &&
    challenge.length > 0 &&
    timingSafeEqualString(token, meta.verifyToken)
  ) {
    return textResponse(challenge, 200);
  }
  throw new AppError(403, "FORBIDDEN", "Webhook verification failed.");
});

/** Meta event delivery. The raw body is verified before JSON parsing. */
export const POST = route(async (req) => {
  const rawBody = Buffer.from(await req.arrayBuffer());
  await handleWhatsAppWebhook(rawBody, req.headers.get("x-hub-signature-256"));
  return json({ received: true });
});
