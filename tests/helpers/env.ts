/**
 * Baseline environment for tests. Applied before every test so one test's
 * env changes never leak into another. DATABASE_URL is set by tests/setup.ts.
 */
export const TEST_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");

const BASELINE: Record<string, string> = {
  ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
  AI_API_KEY: "",
  OPENAI_API_KEY: "",
  AI_MODEL: "gpt-4o-mini",
  AI_BASE_URL: "https://api.openai.com/v1",
  AI_PROVIDER: "",
  AI_MAX_OUTPUT_TOKENS: "700",
  META_APP_ID: "",
  META_APP_SECRET: "",
  META_CONFIG_ID: "",
  WHATSAPP_VERIFY_TOKEN: "",
  WHATSAPP_API_VERSION: "v23.0",
  CRON_SECRET: "",
  COOKIE_SECURE: "false",
  SESSION_TTL_DAYS: "30",
  APP_URL: "http://localhost:3000",
};

export const META_ENV: Record<string, string> = {
  META_APP_ID: "123450000000000",
  META_APP_SECRET: "test-app-secret",
  META_CONFIG_ID: "cfg-test-1",
  WHATSAPP_VERIFY_TOKEN: "verify-token-123",
  ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
};

export const AI_ENV: Record<string, string> = {
  AI_API_KEY: "sk-test-key-not-real",
  AI_MODEL: "test-model",
  AI_BASE_URL: "https://ai.example.test/v1",
  AI_PROVIDER: "testai",
};

export function applyBaselineEnv(): void {
  for (const [key, value] of Object.entries(BASELINE)) {
    process.env[key] = value;
  }
}

export function setEnv(values: Record<string, string | undefined>): void {
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}
