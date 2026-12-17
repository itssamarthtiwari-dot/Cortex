import { describe, expect, it } from "vitest";
import { GET as whatsappRoute } from "@/app/api/workspaces/[workspaceId]/whatsapp/route";
import { POST as connectRoute } from "@/app/api/workspaces/[workspaceId]/whatsapp/connect/route";
import { POST as disconnectRoute } from "@/app/api/workspaces/[workspaceId]/whatsapp/disconnect/route";
import { PATCH as patchAgentRoute } from "@/app/api/workspaces/[workspaceId]/agent/route";
import { getDb } from "@/lib/db/client";
import { whatsappConnections } from "@/lib/db/schema";
import { decryptSecret } from "@/lib/security/crypto";
import { getAgentConfigRow } from "@/lib/agent/service";
import { META_ENV, setEnv } from "./helpers/env";
import {
  addMemberViaApi,
  callRoute,
  jsonResponse,
  makeRequest,
  readBody,
  registerTestUser,
  stubFetch,
  type TestUser,
} from "./helpers/api";

const WABA_ID = "1234567890001";
const PHONE_ID = "9876543210001";
const ACCESS_TOKEN = "EAAG-test-access-token-very-secret";

function stubMetaGraph(
  overrides: {
    tokenStatus?: number;
    tokenBody?: unknown;
    phones?: { id: string; display_phone_number?: string; verified_name?: string }[];
    subscribeStatus?: number;
  } = {},
) {
  return stubFetch((call) => {
    if (call.url.includes("/oauth/access_token")) {
      return jsonResponse(
        overrides.tokenBody ?? { access_token: ACCESS_TOKEN, token_type: "bearer" },
        overrides.tokenStatus ?? 200,
      );
    }
    if (call.url.includes(`/${WABA_ID}/phone_numbers`)) {
      return jsonResponse({
        data: overrides.phones ?? [
          {
            id: PHONE_ID,
            display_phone_number: "+91 98765 43210",
            verified_name: "Acme Support",
          },
        ],
      });
    }
    if (call.url.includes(`/${WABA_ID}/subscribed_apps`)) {
      return jsonResponse({ success: true }, overrides.subscribeStatus ?? 200);
    }
    throw new Error(`Unexpected fetch: ${call.url}`);
  });
}

function connect(user: TestUser, body: unknown = { code: "AQD-test-code", wabaId: WABA_ID, phoneNumberId: PHONE_ID }, workspaceId = user.workspaceId) {
  return callRoute(
    connectRoute,
    makeRequest(`/api/workspaces/${workspaceId}/whatsapp/connect`, "POST", body, {
      cookie: user.cookie,
    }),
    { workspaceId },
  );
}

function getWhatsApp(user: TestUser, workspaceId = user.workspaceId) {
  return callRoute(
    whatsappRoute,
    makeRequest(`/api/workspaces/${workspaceId}/whatsapp`, "GET", undefined, {
      cookie: user.cookie,
    }),
    { workspaceId },
  );
}

describe("WhatsApp platform status", () => {
  it("reports honest unconfigured state with variable names only", async () => {
    setEnv({ ENCRYPTION_KEY: "" });
    const user = await registerTestUser();
    const res = await getWhatsApp(user);
    expect(res.status).toBe(200);
    const body = await readBody(res);
    expect(body).toEqual({
      platform: {
        configured: false,
        embeddedSignupReady: false,
        webhookVerificationReady: false,
        missing: [
          "META_APP_ID",
          "META_APP_SECRET",
          "META_CONFIG_ID",
          "WHATSAPP_VERIFY_TOKEN",
          "ENCRYPTION_KEY",
        ],
        appId: null,
        configId: null,
        apiVersion: "v23.0",
      },
      connection: null,
    });
  });

  it("reports ready platform state when all server credentials exist, exposing only public ids", async () => {
    setEnv(META_ENV);
    const user = await registerTestUser();
    const res = await getWhatsApp(user);
    const body = await readBody(res);
    expect(body.platform).toEqual({
      configured: true,
      embeddedSignupReady: true,
      webhookVerificationReady: true,
      missing: [],
      appId: "123450000000000",
      configId: "cfg-test-1",
      apiVersion: "v23.0",
    });
    expect(body.connection).toBeNull();
    const text = JSON.stringify(body);
    expect(text).not.toContain(META_ENV.META_APP_SECRET);
    expect(text).not.toContain(META_ENV.WHATSAPP_VERIFY_TOKEN);
    expect(text).not.toContain(META_ENV.ENCRYPTION_KEY);
  });
});

describe("Embedded Signup connection", () => {
  it("returns 503 META_NOT_CONFIGURED with the missing variable names", async () => {
    const user = await registerTestUser();
    const res = await connect(user);
    expect(res.status).toBe(503);
    const body = await readBody(res);
    expect(body.error.code).toBe("META_NOT_CONFIGURED");
    expect(body.error.details.missing).toEqual(["META_APP_ID", "META_APP_SECRET"]);

    setEnv({ META_APP_ID: "123", META_APP_SECRET: "secret", ENCRYPTION_KEY: "" });
    const missingKey = await connect(user);
    expect(missingKey.status).toBe(503);
    expect((await readBody(missingKey)).error.details.missing).toEqual(["ENCRYPTION_KEY"]);
    expect(await getDb().select().from(whatsappConnections)).toHaveLength(0);
  });

  it("exchanges the code, verifies the phone number, subscribes and stores the token encrypted", async () => {
    setEnv(META_ENV);
    const user = await registerTestUser();
    const { calls } = stubMetaGraph();

    const res = await connect(user);
    expect(res.status).toBe(200);
    const body = await readBody(res);
    expect(body.platform.configured).toBe(true);
    expect(body.connection).toEqual({
      status: "connected",
      displayPhoneNumber: "+91 98765 43210",
      verifiedName: "Acme Support",
      wabaId: WABA_ID,
      phoneNumberId: PHONE_ID,
      connectedAt: expect.any(String),
      lastError: null,
    });
    expect(JSON.stringify(body)).not.toContain(ACCESS_TOKEN);

    // 1) code exchange, 2) phone number lookup, 3) app subscription
    expect(calls).toHaveLength(3);
    expect(calls[0].url).toContain("https://graph.facebook.com/v23.0/oauth/access_token");
    const oauthParams = new URL(calls[0].url).searchParams;
    expect(oauthParams.get("client_id")).toBe("123450000000000");
    expect(oauthParams.get("client_secret")).toBe("test-app-secret");
    expect(oauthParams.get("code")).toBe("AQD-test-code");
    expect(calls[0].url).not.toContain(ACCESS_TOKEN);

    expect(calls[1].url).toContain(`/${WABA_ID}/phone_numbers`);
    expect((calls[1].init?.headers as Record<string, string>).Authorization).toBe(
      `Bearer ${ACCESS_TOKEN}`,
    );
    expect(calls[2].url).toContain(`/${WABA_ID}/subscribed_apps`);
    expect(calls[2].init?.method).toBe("POST");

    // The token is encrypted at rest, never stored in plaintext.
    const rows = await getDb().select().from(whatsappConnections);
    expect(rows).toHaveLength(1);
    const stored = rows[0];
    expect(stored.accessTokenCiphertext).not.toContain(ACCESS_TOKEN);
    expect(stored.accessTokenCiphertext.startsWith("v1.")).toBe(true);
    expect(decryptSecret(stored.accessTokenCiphertext)).toBe(ACCESS_TOKEN);
    expect(stored.connectedBy).toBe(user.userId);

    // Subsequent GET reports the connection without the token.
    const state = await readBody(await getWhatsApp(user));
    expect(state.connection).toMatchObject({ status: "connected", phoneNumberId: PHONE_ID });
    expect(JSON.stringify(state)).not.toContain(ACCESS_TOKEN);
    expect(JSON.stringify(state)).not.toContain(stored.accessTokenCiphertext);
  });

  it("maps Meta rejections to 502 META_CONNECT_FAILED and stores nothing", async () => {
    setEnv(META_ENV);
    const user = await registerTestUser();

    // Phone number not present in the authorised WABA.
    stubMetaGraph({ phones: [{ id: "111111111111111" }] });
    const wrongPhone = await connect(user);
    expect(wrongPhone.status).toBe(502);
    expect((await readBody(wrongPhone)).error.code).toBe("META_CONNECT_FAILED");

    // Code exchange rejected by Meta.
    stubMetaGraph({
      tokenStatus: 400,
      tokenBody: { error: { message: "Invalid verification code format.", code: 100 } },
    });
    const badCode = await connect(user);
    expect(badCode.status).toBe(502);
    const badCodeBody = await readBody(badCode);
    expect(badCodeBody.error.code).toBe("META_CONNECT_FAILED");
    expect(badCodeBody.error.message).toContain("Invalid verification code");

    // Subscribe refused.
    stubMetaGraph({ subscribeStatus: 500 });
    const subscribeFailed = await connect(user);
    expect(subscribeFailed.status).toBe(502);

    // Network failure.
    stubFetch(() => {
      throw new TypeError("getaddrinfo ENOTFOUND graph.facebook.com");
    });
    const offline = await connect(user);
    expect(offline.status).toBe(502);
    expect((await readBody(offline)).error.code).toBe("META_CONNECT_FAILED");

    expect(await getDb().select().from(whatsappConnections)).toHaveLength(0);
    expect((await readBody(await getWhatsApp(user))).connection).toBeNull();
  });

  it("refuses to connect the same phone number to a second workspace", async () => {
    setEnv(META_ENV);
    const alice = await registerTestUser();
    const bob = await registerTestUser();
    stubMetaGraph();
    expect((await connect(alice)).status).toBe(200);

    const stolen = await connect(bob);
    expect(stolen.status).toBe(409);
    expect((await readBody(stolen)).error.code).toBe("PHONE_NUMBER_ALREADY_CONNECTED");
    expect((await readBody(await getWhatsApp(bob))).connection).toBeNull();
    expect(await getDb().select().from(whatsappConnections)).toHaveLength(1);
  });

  it("reconnecting the same workspace replaces the stored credentials", async () => {
    setEnv(META_ENV);
    const user = await registerTestUser();
    stubMetaGraph();
    expect((await connect(user)).status).toBe(200);

    const refreshedToken = "EAAG-refreshed-token";
    stubFetch((call) => {
      if (call.url.includes("/oauth/access_token")) {
        return jsonResponse({ access_token: refreshedToken });
      }
      if (call.url.includes(`/${WABA_ID}/phone_numbers`)) {
        return jsonResponse({
          data: [
            { id: PHONE_ID, display_phone_number: "+91 90000 00000", verified_name: "Acme Renamed" },
          ],
        });
      }
      if (call.url.includes(`/${WABA_ID}/subscribed_apps`)) {
        return jsonResponse({ success: true });
      }
      throw new Error(call.url);
    });
    const again = await connect(user);
    expect(again.status).toBe(200);
    const rows = await getDb().select().from(whatsappConnections);
    expect(rows).toHaveLength(1);
    expect(decryptSecret(rows[0].accessTokenCiphertext)).toBe(refreshedToken);
    expect((await readBody(again)).connection).toMatchObject({
      displayPhoneNumber: "+91 90000 00000",
      verifiedName: "Acme Renamed",
    });
  });

  it("validates the connect payload and enforces admin role", async () => {
    setEnv(META_ENV);
    const owner = await registerTestUser({ name: "Owner" });
    const member = await registerTestUser({ name: "Member" });
    await addMemberViaApi(owner, owner.workspaceId, member.email, "member");
    stubMetaGraph();

    const badIds = await connect(owner, {
      code: "AQD-test-code",
      wabaId: "not-a-number",
      phoneNumberId: PHONE_ID,
    });
    expect(badIds.status).toBe(400);
    expect((await readBody(badIds)).error.code).toBe("VALIDATION_ERROR");

    const noCode = await connect(owner, { wabaId: WABA_ID, phoneNumberId: PHONE_ID });
    expect(noCode.status).toBe(400);

    const memberConnect = await connect(
      member,
      { code: "AQD-test-code", wabaId: WABA_ID, phoneNumberId: PHONE_ID },
      owner.workspaceId,
    );
    expect(memberConnect.status).toBe(403);
    expect((await readBody(memberConnect)).error.code).toBe("FORBIDDEN");

    const memberRead = await getWhatsApp(member, owner.workspaceId);
    expect(memberRead.status).toBe(200);
  });
});

describe("disconnect", () => {
  it("deletes the connection and pauses the agent", async () => {
    setEnv(META_ENV);
    const user = await registerTestUser();
    const ws = user.workspaceId;
    stubMetaGraph();
    expect((await connect(user)).status).toBe(200);

    const enable = await callRoute(
      patchAgentRoute,
      makeRequest(`/api/workspaces/${ws}/agent`, "PATCH", { enabled: true }, { cookie: user.cookie }),
      { workspaceId: ws },
    );
    expect(enable.status).toBe(200);
    expect((await getAgentConfigRow(ws)).enabled).toBe(true);

    const res = await callRoute(
      disconnectRoute,
      makeRequest(`/api/workspaces/${ws}/whatsapp/disconnect`, "POST", undefined, {
        cookie: user.cookie,
      }),
      { workspaceId: ws },
    );
    expect(res.status).toBe(200);
    expect(await readBody(res)).toEqual({ connection: null, agentEnabled: false });
    expect(await getDb().select().from(whatsappConnections)).toHaveLength(0);
    expect((await getAgentConfigRow(ws)).enabled).toBe(false);

    const state = await readBody(await getWhatsApp(user));
    expect(state.connection).toBeNull();
    expect(state.platform.configured).toBe(true);

    // Disconnecting when nothing is connected is idempotent.
    const again = await callRoute(
      disconnectRoute,
      makeRequest(`/api/workspaces/${ws}/whatsapp/disconnect`, "POST", undefined, {
        cookie: user.cookie,
      }),
      { workspaceId: ws },
    );
    expect(again.status).toBe(200);
    expect(await readBody(again)).toEqual({ connection: null, agentEnabled: false });
  });

  it("forbids members from disconnecting", async () => {
    setEnv(META_ENV);
    const owner = await registerTestUser({ name: "Owner" });
    const member = await registerTestUser({ name: "Member" });
    await addMemberViaApi(owner, owner.workspaceId, member.email, "member");
    stubMetaGraph();
    expect((await connect(owner)).status).toBe(200);
    const res = await callRoute(
      disconnectRoute,
      makeRequest(
        `/api/workspaces/${owner.workspaceId}/whatsapp/disconnect`,
        "POST",
        undefined,
        { cookie: member.cookie },
      ),
      { workspaceId: owner.workspaceId },
    );
    expect(res.status).toBe(403);
    expect(await getDb().select().from(whatsappConnections)).toHaveLength(1);
  });
});
