export const AGENT_TONES = [
  "friendly_professional",
  "warm_conversational",
  "clear_concise",
  "formal_informative",
] as const;

export type AgentTone = (typeof AGENT_TONES)[number];

export const DEFAULT_AGENT_TONE: AgentTone = "friendly_professional";

export const TONE_LABELS: Record<AgentTone, string> = {
  friendly_professional: "Friendly & professional",
  warm_conversational: "Warm & conversational",
  clear_concise: "Clear & concise",
  formal_informative: "Formal & informative",
};

export const TONE_GUIDANCE: Record<AgentTone, string> = {
  friendly_professional:
    "Be friendly, polite and professional. Use plain, approachable language and short paragraphs.",
  warm_conversational:
    "Be warm and conversational, like a helpful team member. Contractions and a light, positive tone are welcome.",
  clear_concise:
    "Be clear and concise. Prefer short sentences and bullet-free plain text; get to the point quickly.",
  formal_informative:
    "Be formal and informative. Use complete, polished sentences and avoid slang or emoji.",
};

export const DEFAULT_AGENT_NAME = "Cortex Assistant";

export const DEFAULT_AGENT_INSTRUCTIONS =
  "You are a helpful assistant for my business. Be clear, friendly, and concise. If you don't know something, say so and offer to connect the person with me.";

export const DEFAULT_HANDOFF_KEYWORDS: string[] = [];

export const MAX_HANDOFF_KEYWORDS = 20;
export const MAX_KEYWORD_LENGTH = 40;

export function isAgentTone(value: string): value is AgentTone {
  return (AGENT_TONES as readonly string[]).includes(value);
}

export function toneLabel(tone: string): string {
  return isAgentTone(tone) ? TONE_LABELS[tone] : tone;
}

export function toneGuidance(tone: string): string {
  return isAgentTone(tone) ? TONE_GUIDANCE[tone] : TONE_GUIDANCE[DEFAULT_AGENT_TONE];
}

export function normalizeKeywords(keywords: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of keywords) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
    if (result.length >= MAX_HANDOFF_KEYWORDS) break;
  }
  return result;
}
