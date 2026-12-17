/**
 * Server-side configuration. Every getter reads `process.env` at call time so
 * tests and long-running processes observe changes. Secrets are never logged
 * or returned by API helpers; use `missingConfigNames()` for public status.
 */

function readEnv(name: string): string {
  return process.env[name]?.trim() ?? "";
}

export function isProduction(): boolean {
  return process.env.NODE_ENV === "production";
}

export function getAppUrl(): string {
  return (readEnv("APP_URL") || "http://localhost:3000").replace(/\/+$/, "");
}

export function getSessionTtlDays(): number {
  const parsed = Number.parseInt(readEnv("SESSION_TTL_DAYS") || "30", 10);
  if (!Number.isFinite(parsed) || parsed < 1) return 30;
  return Math.min(parsed, 365);
}

export function isCookieSecure(): boolean {
  const raw = readEnv("COOKIE_SECURE").toLowerCase();
  if (raw === "true") return true;
  if (raw === "false") return false;
  return isProduction();
}

export function getCronSecret(): string {
  return readEnv("CRON_SECRET");
}

export function getEncryptionKeyValue(): string {
  return readEnv("ENCRYPTION_KEY");
}

export type AiConfig = {
  configured: boolean;
  apiKey: string;
  model: string;
  baseUrl: string;
  provider: string;
  maxOutputTokens: number;
};

export function deriveProviderName(baseUrl: string): string {
  let host = "";
  try {
    host = new URL(baseUrl).hostname.toLowerCase();
  } catch {
    return "custom";
  }
  if (host.includes("openrouter")) return "openrouter";
  if (host.includes("groq")) return "groq";
  if (host.includes("openai")) return "openai";
  if (host === "localhost" || host === "127.0.0.1" || host === "::1") return "local";
  if (host.includes("together")) return "together";
  if (host.includes("fireworks")) return "fireworks";
  if (host.includes("deepseek")) return "deepseek";
  if (host.includes("mistral")) return "mistral";
  return host || "custom";
}

export function getAiConfig(): AiConfig {
  const apiKey = readEnv("AI_API_KEY") || readEnv("OPENAI_API_KEY");
  const baseUrl = (readEnv("AI_BASE_URL") || "https://api.openai.com/v1").replace(/\/+$/, "");
  const model = readEnv("AI_MODEL") || "gpt-4o-mini";
  const provider = readEnv("AI_PROVIDER") || deriveProviderName(baseUrl);
  const rawMax = Number.parseInt(readEnv("AI_MAX_OUTPUT_TOKENS") || "700", 10);
  const maxOutputTokens = Number.isFinite(rawMax) ? Math.min(Math.max(rawMax, 64), 4096) : 700;
  return { configured: Boolean(apiKey), apiKey, model, baseUrl, provider, maxOutputTokens };
}

export type MetaConfig = {
  appId: string;
  appSecret: string;
  configId: string;
  verifyToken: string;
  apiVersion: string;
};

export function getMetaConfig(): MetaConfig {
  return {
    appId: readEnv("META_APP_ID"),
    appSecret: readEnv("META_APP_SECRET"),
    configId: readEnv("META_CONFIG_ID"),
    verifyToken: readEnv("WHATSAPP_VERIFY_TOKEN"),
    apiVersion: readEnv("WHATSAPP_API_VERSION") || "v23.0",
  };
}

export type PlatformStatus = {
  configured: boolean;
  embeddedSignupReady: boolean;
  webhookVerificationReady: boolean;
  missing: string[];
  appId: string | null;
  configId: string | null;
  apiVersion: string;
};

/** Names of required WhatsApp environment variables that are currently unset. */
export function whatsappMissingConfigNames(): string[] {
  const meta = getMetaConfig();
  const missing: string[] = [];
  if (!meta.appId) missing.push("META_APP_ID");
  if (!meta.appSecret) missing.push("META_APP_SECRET");
  if (!meta.configId) missing.push("META_CONFIG_ID");
  if (!meta.verifyToken) missing.push("WHATSAPP_VERIFY_TOKEN");
  if (!getEncryptionKeyValue()) missing.push("ENCRYPTION_KEY");
  return missing;
}

export function getWhatsAppPlatformStatus(): PlatformStatus {
  const meta = getMetaConfig();
  const missing = whatsappMissingConfigNames();
  const hasEncryptionKey = Boolean(getEncryptionKeyValue());
  return {
    configured: missing.length === 0,
    embeddedSignupReady: Boolean(meta.appId && meta.appSecret && meta.configId && hasEncryptionKey),
    webhookVerificationReady: Boolean(meta.verifyToken && meta.appSecret),
    missing,
    appId: meta.appId || null,
    configId: meta.configId || null,
    apiVersion: meta.apiVersion,
  };
}

export function isAiConfigured(): boolean {
  return getAiConfig().configured;
}
