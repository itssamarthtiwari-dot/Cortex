import { getMetaConfig } from "@/lib/config";
import { AppError } from "@/lib/api/errors";

/** Error raised when Meta's Graph API rejects a request or is unreachable. */
export class WhatsAppApiError extends Error {
  readonly httpStatus: number;
  readonly providerCode: string | null;

  constructor(httpStatus: number, providerCode: string | null, message: string) {
    super(message);
    this.name = "WhatsAppApiError";
    this.httpStatus = httpStatus;
    this.providerCode = providerCode;
  }
}

type GraphErrorBody = { error?: { message?: unknown; code?: unknown } };

async function graphFetch(
  path: string,
  init: { method?: string; token?: string; body?: unknown; timeoutMs?: number } = {},
): Promise<unknown> {
  const { apiVersion } = getMetaConfig();
  const url = `https://graph.facebook.com/${apiVersion}/${path.replace(/^\/+/, "")}`;
  const headers: Record<string, string> = { Accept: "application/json" };
  if (init.token) headers.Authorization = `Bearer ${init.token}`;
  if (init.body !== undefined) headers["Content-Type"] = "application/json";

  let response: Response;
  try {
    response = await fetch(url, {
      method: init.method ?? "GET",
      headers,
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      signal: AbortSignal.timeout(init.timeoutMs ?? 15_000),
    });
  } catch (error) {
    console.error(
      "[cortex] WhatsApp Graph request failed:",
      error instanceof Error ? error.message : "unknown error",
    );
    throw new WhatsAppApiError(0, null, "Meta could not be reached. Check the connection and try again.");
  }

  const text = await response.text();
  let parsed: unknown = null;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }

  if (!response.ok) {
    const graphError = (parsed as GraphErrorBody | null)?.error;
    const message =
      typeof graphError?.message === "string"
        ? graphError.message.replace(/\s+/g, " ").slice(0, 300)
        : `Meta returned HTTP ${response.status}.`;
    const providerCode = graphError?.code !== undefined ? String(graphError.code) : null;
    console.error(
      `[cortex] WhatsApp Graph error HTTP ${response.status} code=${providerCode ?? "n/a"}: ${message}`,
    );
    throw new WhatsAppApiError(response.status, providerCode, message);
  }

  return parsed;
}

export const MAX_WHATSAPP_TEXT_LENGTH = 4096;

/** Sends a plain-text WhatsApp message. Returns Meta's message id (wamid). */
export async function sendWhatsAppText(input: {
  phoneNumberId: string;
  accessToken: string;
  to: string;
  body: string;
}): Promise<{ providerMessageId: string }> {
  if (!input.body.trim()) {
    throw new WhatsAppApiError(400, null, "Message body cannot be empty.");
  }
  if (input.body.length > MAX_WHATSAPP_TEXT_LENGTH) {
    throw new WhatsAppApiError(400, null, "Message body exceeds WhatsApp's 4096 character limit.");
  }
  const to = input.to.replace(/[^\d]/g, "");
  if (!/^\d{5,20}$/.test(to)) {
    throw new WhatsAppApiError(400, null, "Recipient phone number is not a valid WhatsApp id.");
  }

  const payload = (await graphFetch(`${encodeURIComponent(input.phoneNumberId)}/messages`, {
    method: "POST",
    token: input.accessToken,
    body: {
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to,
      type: "text",
      text: { preview_url: false, body: input.body },
    },
    timeoutMs: 20_000,
  })) as { messages?: { id?: unknown }[] } | null;

  const providerMessageId = payload?.messages?.[0]?.id;
  if (typeof providerMessageId !== "string" || !providerMessageId) {
    throw new WhatsAppApiError(502, null, "Meta accepted the request but did not return a message id.");
  }
  return { providerMessageId };
}

/** Exchanges a Meta Embedded Signup code for a business access token. */
export async function exchangeEmbeddedSignupCode(code: string): Promise<{ accessToken: string }> {
  const meta = getMetaConfig();
  if (!meta.appId || !meta.appSecret) {
    throw new AppError(503, "META_NOT_CONFIGURED", "Meta app credentials are not configured on the server.", {
      missing: [!meta.appId ? "META_APP_ID" : null, !meta.appSecret ? "META_APP_SECRET" : null].filter(Boolean),
    });
  }
  const params = new URLSearchParams({
    client_id: meta.appId,
    client_secret: meta.appSecret,
    code,
  });
  const payload = (await graphFetch(`oauth/access_token?${params.toString()}`, {
    method: "GET",
    timeoutMs: 15_000,
  })) as { access_token?: unknown } | null;
  if (typeof payload?.access_token !== "string" || !payload.access_token) {
    throw new WhatsAppApiError(502, null, "Meta did not return an access token for this signup code.");
  }
  return { accessToken: payload.access_token };
}

export type WabaPhoneNumber = {
  id: string;
  displayPhoneNumber: string | null;
  verifiedName: string | null;
};

/** Lists phone numbers belonging to a WhatsApp Business Account. */
export async function getWabaPhoneNumbers(input: {
  wabaId: string;
  accessToken: string;
}): Promise<WabaPhoneNumber[]> {
  const payload = (await graphFetch(
    `${encodeURIComponent(input.wabaId)}/phone_numbers?fields=id,display_phone_number,verified_name&limit=100`,
    { method: "GET", token: input.accessToken },
  )) as { data?: { id?: unknown; display_phone_number?: unknown; verified_name?: unknown }[] } | null;

  const data = payload?.data;
  if (!Array.isArray(data)) return [];
  return data
    .filter((item) => typeof item?.id === "string")
    .map((item) => ({
      id: String(item.id),
      displayPhoneNumber: typeof item.display_phone_number === "string" ? item.display_phone_number : null,
      verifiedName: typeof item.verified_name === "string" ? item.verified_name : null,
    }));
}

/** Subscribes the Cortex Meta app to a workspace's WABA so webhooks arrive. */
export async function subscribeAppToWaba(input: { wabaId: string; accessToken: string }): Promise<void> {
  const payload = (await graphFetch(`${encodeURIComponent(input.wabaId)}/subscribed_apps`, {
    method: "POST",
    token: input.accessToken,
  })) as { success?: unknown } | null;
  if (payload && payload.success === false) {
    throw new WhatsAppApiError(502, null, "Meta refused to subscribe the app to this WhatsApp Business account.");
  }
}
