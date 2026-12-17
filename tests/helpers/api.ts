import { expect, vi } from "vitest";
import { randomUUID } from "node:crypto";
import {
  cookieHeaderFromToken,
  extractSessionTokenFromSetCookie,
} from "@/lib/auth/session";
import { POST as registerRoute } from "@/app/api/auth/register/route";
import { saveConnection } from "@/lib/whatsapp/connection";
import { getAgentConfigRow, updateAgentConfig } from "@/lib/agent/service";
import { META_ENV, TEST_ENCRYPTION_KEY, setEnv } from "./env";

export const ORIGIN = "http://localhost:3000";

// Route handlers all share (req, ctx) but type ctx with their own params shape.
type Handler = (req: Request, ctx?: any) => Promise<Response>;

export function makeRequest(
  urlPath: string,
  method: string,
  body?: unknown,
  opts: { cookie?: string; headers?: Record<string, string> } = {},
): Request {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (body !== undefined && !("content-type" in headers)) {
    headers["content-type"] = "application/json";
  }
  if (opts.cookie) headers.cookie = opts.cookie;
  return new Request(`${ORIGIN}${urlPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

export async function callRoute(
  handler: Handler,
  req: Request,
  params?: Record<string, string>,
): Promise<Response> {
  return handler(req, params ? { params: Promise.resolve(params) } : undefined);
}

export async function readBody<T = any>(res: Response): Promise<T> {
  const text = await res.text();
  if (!text) return null as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    return text as unknown as T;
  }
}

export type TestUser = {
  email: string;
  password: string;
  userId: string;
  workspaceId: string;
  cookie: string;
  setCookie: string;
  user: { id: string; name: string; email: string };
};

export async function registerTestUser(
  input: { name?: string; email?: string; password?: string; workspaceName?: string } = {},
): Promise<TestUser> {
  const email = input.email ?? `user-${randomUUID()}@example.com`;
  const password = input.password ?? "correct-horse-1";
  const res = await callRoute(
    registerRoute as unknown as Handler,
    makeRequest("/api/auth/register", "POST", {
      name: input.name ?? "Test User",
      email,
      password,
      workspaceName: input.workspaceName,
    }),
  );
  expect(res.status).toBe(201);
  const setCookie = res.headers.get("set-cookie");
  expect(setCookie).toBeTruthy();
  const token = extractSessionTokenFromSetCookie(setCookie);
  expect(token).toBeTruthy();
  const body = await readBody(res);
  const workspaceId = body.workspaces[0].id as string;
  return {
    email,
    password,
    userId: body.user.id,
    workspaceId,
    cookie: cookieHeaderFromToken(token!),
    setCookie: setCookie!,
    user: body.user,
  };
}

export type FetchCall = { url: string; init?: RequestInit; body?: any };

/**
 * Stubs global fetch with a handler. The handler receives the parsed request
 * body (when JSON) and returns a Response. Every call is recorded.
 */
export function stubFetch(
  handler: (call: FetchCall) => Response | Promise<Response>,
): { calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const mock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    let parsedBody: any;
    if (typeof init?.body === "string") {
      try {
        parsedBody = JSON.parse(init.body);
      } catch {
        parsedBody = init.body;
      }
    }
    const call = { url, init, body: parsedBody };
    calls.push(call);
    return handler(call);
  });
  vi.stubGlobal("fetch", mock);
  return { calls };
}

export function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/**
 * Directly stores a connected WhatsApp channel and (optionally) activates the
 * agent, bypassing the Meta OAuth flow. Used for tests of downstream flows.
 */
export async function connectWorkspaceDirect(
  workspaceId: string,
  userId: string,
  opts: { phoneNumberId?: string; wabaId?: string; accessToken?: string; enableAgent?: boolean } = {},
): Promise<{ phoneNumberId: string; wabaId: string; accessToken: string }> {
  const phoneNumberId = opts.phoneNumberId ?? "9876543210001";
  const wabaId = opts.wabaId ?? "1234567890001";
  const accessToken = opts.accessToken ?? "EAAG-test-access-token";
  await saveConnection({
    workspaceId,
    userId,
    wabaId,
    phoneNumberId,
    displayPhoneNumber: "+91 98765 43210",
    verifiedName: "Test Business",
    accessToken,
  });
  if (opts.enableAgent) {
    await updateAgentConfig({ workspaceId, userId, changes: { enabled: true } });
  }
  return { phoneNumberId, wabaId, accessToken };
}

export function enableMetaEnv(): void {
  setEnv(META_ENV);
}

export function enableEncryptionForDirectUse(): void {
  setEnv({ ENCRYPTION_KEY: TEST_ENCRYPTION_KEY });
}

/** Adds an existing account to a workspace through the API as another user. */
export async function addMemberViaApi(
  actor: { cookie: string },
  workspaceId: string,
  email: string,
  role: "owner" | "admin" | "member" = "member",
): Promise<{ status: number; body: any }> {
  const { POST: addMemberRoute } = await import("@/app/api/workspaces/[workspaceId]/members/route");
  const res = await callRoute(
    addMemberRoute as unknown as Handler,
    makeRequest(
      `/api/workspaces/${workspaceId}/members`,
      "POST",
      { email, role },
      { cookie: actor.cookie },
    ),
    { workspaceId },
  );
  return { status: res.status, body: await readBody(res) };
}

export { getAgentConfigRow };
