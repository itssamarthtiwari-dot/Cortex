import { describe, expect, it } from "vitest";
import { GET as healthRoute } from "@/app/api/health/route";
import { getWhatsAppPlatformStatus, getAiConfig } from "@/lib/config";
import { AI_ENV, META_ENV, TEST_ENCRYPTION_KEY, setEnv } from "./helpers/env";
import { callRoute, readBody } from "./helpers/api";

function health() {
  return callRoute(healthRoute, new Request("http://localhost:3000/api/health"));
}

describe("GET /api/health", () => {
  it("reports ok with honest unconfigured flags and never requires auth", async () => {
    const res = await health();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("content-type")).toContain("application/json");
    const body = await readBody(res);

    expect(Object.keys(body).sort()).toEqual(
      ["aiConfigured", "database", "status", "timestamp", "whatsapp"].sort(),
    );
    expect(body).toMatchObject({
      status: "ok",
      database: "ok",
      aiConfigured: false,
      whatsapp: {
        configured: false,
        embeddedSignupReady: false,
        webhookVerificationReady: false,
      },
    });
    expect(new Date(body.timestamp).toISOString()).toBe(body.timestamp);
    expect(Object.keys(body.whatsapp).sort()).toEqual(
      ["configured", "embeddedSignupReady", "webhookVerificationReady"].sort(),
    );
  });

  it("reports configured flags when services are set up, without leaking any secret values", async () => {
    setEnv({ ...META_ENV, ...AI_ENV });
    const res = await health();
    expect(res.status).toBe(200);
    const body = await readBody(res);
    expect(body).toMatchObject({
      status: "ok",
      database: "ok",
      aiConfigured: true,
      whatsapp: {
        configured: true,
        embeddedSignupReady: true,
        webhookVerificationReady: true,
      },
    });

    const text = JSON.stringify(body);
    for (const secret of [
      AI_ENV.AI_API_KEY,
      META_ENV.META_APP_SECRET,
      META_ENV.WHATSAPP_VERIFY_TOKEN,
      TEST_ENCRYPTION_KEY,
      "sk-test-key-not-real",
      "test-app-secret",
      "verify-token-123",
    ]) {
      expect(text).not.toContain(secret);
    }
  });

  it("reflects partial configuration flags independently", async () => {
    // App id + secret only: webhook verification only needs the secret + verify token,
    // Embedded Signup needs config id and encryption key too.
    setEnv({
      META_APP_ID: "12345",
      META_APP_SECRET: "partial-secret",
      META_CONFIG_ID: "",
      WHATSAPP_VERIFY_TOKEN: "verify-partial",
      ENCRYPTION_KEY: "",
    });
    const partial = await readBody(await health());
    expect(partial.whatsapp).toEqual({
      configured: false,
      embeddedSignupReady: false,
      webhookVerificationReady: true,
    });

    // Without a verify token, webhook verification is not ready even if a secret exists.
    setEnv({ WHATSAPP_VERIFY_TOKEN: "" });
    const noVerify = await readBody(await health());
    expect(noVerify.whatsapp.webhookVerificationReady).toBe(false);
    expect(noVerify.whatsapp.configured).toBe(false);

    // AI accepts OPENAI_API_KEY as a fallback.
    setEnv({ AI_API_KEY: "", OPENAI_API_KEY: "sk-fallback-key" });
    const fallback = await readBody(await health());
    expect(fallback.aiConfigured).toBe(true);
    expect(getAiConfig().apiKey).toBe("sk-fallback-key");
    expect(JSON.stringify(fallback)).not.toContain("sk-fallback-key");
  });

  it("exposes variable names, never values, in the WhatsApp platform helper", () => {
    setEnv({ META_APP_ID: "", WHATSAPP_VERIFY_TOKEN: "super-secret-verify-token" });
    const status = getWhatsAppPlatformStatus();
    expect(status.configured).toBe(false);
    // The baseline test key satisfies ENCRYPTION_KEY, and the verify token is set.
    expect(status.missing).toEqual(["META_APP_ID", "META_APP_SECRET", "META_CONFIG_ID"]);
    expect(status.missing).not.toContain("WHATSAPP_VERIFY_TOKEN");
    expect(status.missing).not.toContain("ENCRYPTION_KEY");
    expect(JSON.stringify(status)).not.toContain("super-secret-verify-token");
  });
});
