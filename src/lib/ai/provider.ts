import { getAiConfig } from "@/lib/config";
import { AppError } from "@/lib/api/errors";
import { getDb } from "@/lib/db/client";
import { aiUsage } from "@/lib/db/schema";
import { newId } from "@/lib/ids";

export type ChatRole = "system" | "user" | "assistant";

export type ChatMessage = {
  role: ChatRole;
  content: string;
};

export type AiUsage = {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
};

export type AiResult = {
  content: string;
  model: string;
  provider: string;
  usage: AiUsage;
};

function toTokenCount(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

function extractProviderMessage(raw: string): string {
  try {
    const parsed = JSON.parse(raw) as { error?: { message?: unknown } };
    if (typeof parsed?.error?.message === "string") {
      return parsed.error.message.replace(/\s+/g, " ").slice(0, 200);
    }
  } catch {
    // Non-JSON error body; fall through.
  }
  return "";
}

/**
 * Calls an OpenAI-compatible Chat Completions endpoint. The API key never
 * leaves the server. Throws AI_NOT_CONFIGURED (503) or AI_PROVIDER_ERROR (502)
 * — callers must not fabricate a reply when this throws.
 */
export async function createChatCompletion(
  messages: ChatMessage[],
  opts: { maxOutputTokens?: number; temperature?: number } = {},
): Promise<AiResult> {
  const config = getAiConfig();
  if (!config.configured) {
    throw new AppError(
      503,
      "AI_NOT_CONFIGURED",
      "AI replies are not configured on the server. Add AI_API_KEY to enable them.",
      { missing: ["AI_API_KEY"] },
    );
  }

  let response: Response;
  try {
    response = await fetch(`${config.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({
        model: config.model,
        messages,
        temperature: opts.temperature ?? 0.3,
        max_tokens: opts.maxOutputTokens ?? config.maxOutputTokens,
      }),
      signal: AbortSignal.timeout(45_000),
    });
  } catch (error) {
    console.error(
      "[cortex] AI provider request failed:",
      error instanceof Error ? error.message : "unknown error",
    );
    throw new AppError(502, "AI_PROVIDER_ERROR", "The AI provider could not be reached. Please try again.");
  }

  const rawBody = await response.text();
  if (!response.ok) {
    const providerMessage = extractProviderMessage(rawBody);
    console.error(`[cortex] AI provider returned HTTP ${response.status}: ${providerMessage || "(no message)"}`);
    throw new AppError(
      502,
      "AI_PROVIDER_ERROR",
      providerMessage
        ? `The AI provider rejected the request: ${providerMessage}`
        : `The AI provider rejected the request (HTTP ${response.status}).`,
    );
  }

  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    throw new AppError(502, "AI_PROVIDER_ERROR", "The AI provider returned an unreadable response.");
  }

  const data = payload as {
    model?: unknown;
    choices?: { message?: { content?: unknown } }[];
    usage?: { prompt_tokens?: unknown; completion_tokens?: unknown; total_tokens?: unknown };
  };
  const content = data.choices?.[0]?.message?.content;
  if (typeof content !== "string" || !content.trim()) {
    throw new AppError(502, "AI_PROVIDER_ERROR", "The AI provider returned an empty response.");
  }

  const promptTokens = toTokenCount(data.usage?.prompt_tokens);
  const completionTokens = toTokenCount(data.usage?.completion_tokens);
  const totalTokens = toTokenCount(data.usage?.total_tokens) || promptTokens + completionTokens;

  return {
    content: content.trim(),
    model: typeof data.model === "string" && data.model.trim() ? data.model.trim() : config.model,
    provider: config.provider,
    usage: { promptTokens, completionTokens, totalTokens },
  };
}

/** Persists token usage so /usage reports real numbers, not estimates. */
export async function recordAiUsage(input: {
  workspaceId: string;
  conversationId?: string | null;
  messageId?: string | null;
  result: AiResult;
}): Promise<void> {
  try {
    await getDb()
      .insert(aiUsage)
      .values({
        id: newId("aiu"),
        workspaceId: input.workspaceId,
        conversationId: input.conversationId ?? null,
        messageId: input.messageId ?? null,
        provider: input.result.provider,
        model: input.result.model,
        promptTokens: input.result.usage.promptTokens,
        completionTokens: input.result.usage.completionTokens,
        totalTokens: input.result.usage.totalTokens,
      });
  } catch (error) {
    console.error("[cortex] Failed to record AI usage:", error);
  }
}
