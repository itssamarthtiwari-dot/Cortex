import { POST as webhookRoute } from "@/app/api/webhooks/whatsapp/route";
import { computeWebhookSignature } from "@/lib/whatsapp/webhook";
import { AI_ENV, META_ENV, setEnv } from "./env";
import {
  ORIGIN,
  callRoute,
  connectWorkspaceDirect,
  jsonResponse,
  readBody,
  registerTestUser,
  stubFetch,
  type FetchCall,
} from "./api";

export const FLOW_PHONE_ID = "9876543210001";
export const FLOW_WABA_ID = "1234567890001";
export const FLOW_TOKEN = "EAAG-test-access-token";
export const CUSTOMER_WA_ID = "919000000001";
export const AI_URL = "https://ai.example.test/v1/chat/completions";

export function setupWebhookEnv(): void {
  setEnv({ ...META_ENV, ...AI_ENV });
}

export async function setupWorkspaceFlow(
  opts: { enableAgent?: boolean; connect?: boolean; name?: string } = {},
) {
  const user = await registerTestUser({ name: opts.name ?? "Flow Owner" });
  const ws = user.workspaceId;
  if (opts.connect !== false) {
    await connectWorkspaceDirect(ws, user.userId, {
      enableAgent: opts.enableAgent ?? true,
      phoneNumberId: FLOW_PHONE_ID,
      wabaId: FLOW_WABA_ID,
      accessToken: FLOW_TOKEN,
    });
  }
  return { user, ws };
}

export function aiReplyBody(
  content = "We are open Monday to Friday, 9:00 to 17:00.",
  tokens: [number, number, number] = [150, 20, 170],
) {
  return {
    id: "chatcmpl-flow",
    model: "test-model",
    choices: [{ index: 0, message: { role: "assistant", content } }],
    usage: { prompt_tokens: tokens[0], completion_tokens: tokens[1], total_tokens: tokens[2] },
  };
}

/**
 * Stubs global fetch so the AI provider and the WhatsApp Graph API both work.
 * Any other outbound request fails the test loudly.
 */
export function stubPipeline(
  opts: {
    ai?: (call: FetchCall) => Response | Promise<Response>;
    graph?: (call: FetchCall, index: number) => Response | Promise<Response>;
    aiText?: string;
  } = {},
) {
  let outboundSeq = 0;
  // Provider message ids must be unique across the whole test database.
  const runId = Math.random().toString(36).slice(2, 10);
  const stub = stubFetch((call) => {
    if (call.url === AI_URL) {
      if (opts.ai) return opts.ai(call);
      return jsonResponse(aiReplyBody(opts.aiText));
    }
    if (call.url.startsWith("https://graph.facebook.com/")) {
      const index = outboundSeq;
      if (opts.graph) return opts.graph(call, index);
      outboundSeq += 1;
      return jsonResponse({
        messaging_product: "whatsapp",
        messages: [{ id: `wamid.out.${runId}.${outboundSeq}` }],
      });
    }
    throw new Error(`Unexpected fetch: ${call.url}`);
  });
  return {
    calls: stub.calls,
    get aiCalls() {
      return stub.calls.filter((c) => c.url === AI_URL);
    },
    get graphCalls() {
      return stub.calls.filter((c) => c.url.includes("graph.facebook.com"));
    },
  };
}

export function textWebhookPayload(
  opts: {
    phoneNumberId?: string;
    from?: string;
    name?: string;
    body?: string;
    messageId?: string;
    type?: string;
    withText?: boolean;
  } = {},
) {
  const from = opts.from ?? CUSTOMER_WA_ID;
  const type = opts.type ?? "text";
  const message: Record<string, unknown> = {
    from,
    id: opts.messageId ?? "wamid.in.1",
    timestamp: "1766000000",
    type,
  };
  if ((opts.withText ?? type === "text") && opts.body !== undefined) {
    message.text = { body: opts.body };
  } else if ((opts.withText ?? type === "text") && opts.body === undefined) {
    message.text = { body: "Hello" };
  }
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "waba-1",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: {
                display_phone_number: "919876543210",
                phone_number_id: opts.phoneNumberId ?? FLOW_PHONE_ID,
              },
              contacts: [{ wa_id: from, profile: { name: opts.name ?? "Aarav" } }],
              messages: [message],
            },
          },
        ],
      },
    ],
  };
}

export function statusWebhookPayload(opts: {
  phoneNumberId?: string;
  messageId: string;
  status: string;
  errors?: { code?: number | string; title?: string; message?: string }[];
}) {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "waba-1",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: {
                display_phone_number: "919876543210",
                phone_number_id: opts.phoneNumberId ?? FLOW_PHONE_ID,
              },
              statuses: [
                {
                  id: opts.messageId,
                  status: opts.status,
                  timestamp: "1766000001",
                  recipient_id: CUSTOMER_WA_ID,
                  ...(opts.errors ? { errors: opts.errors } : {}),
                },
              ],
            },
          },
        ],
      },
    ],
  };
}

export async function postSignedWebhook(
  payload: unknown,
  opts: {
    signature?: string | null;
    secret?: string;
    rawOverride?: string;
  } = {},
) {
  const raw = opts.rawOverride ?? JSON.stringify(payload);
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (opts.signature !== null) {
    headers["x-hub-signature-256"] =
      opts.signature ?? computeWebhookSignature(raw, opts.secret ?? META_ENV.META_APP_SECRET);
  }
  const req = new Request(`${ORIGIN}/api/webhooks/whatsapp`, {
    method: "POST",
    headers,
    body: raw,
  });
  const res = await callRoute(webhookRoute, req);
  return { res, body: await readBody(res) };
}
