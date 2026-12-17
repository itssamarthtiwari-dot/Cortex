import type { AgentConfigRow } from "@/lib/db/schema";
import { toneGuidance } from "./defaults";

export type KnowledgeContextItem = {
  sourceTitle: string;
  chunkIndex: number;
  content: string;
};

export type PromptAgent = Pick<AgentConfigRow, "name" | "tone" | "instructions" | "handoffEnabled">;

/**
 * Builds the system prompt. Business facts come only from the owner's
 * instructions and retrieved knowledge chunks; the model is explicitly told
 * not to invent facts or claim actions it cannot perform.
 */
export function buildSystemPrompt(input: { agent: PromptAgent; knowledge: KnowledgeContextItem[] }): string {
  const { agent, knowledge } = input;
  const lines: string[] = [];

  lines.push(
    `You are ${agent.name.trim() || "the business assistant"}, the WhatsApp customer support assistant for this business.`,
  );
  lines.push(`Communication style: ${toneGuidance(agent.tone)}`);
  lines.push("");
  lines.push("Business instructions from the owner:");
  lines.push(agent.instructions.trim());
  lines.push("");
  lines.push("Rules you must always follow:");
  lines.push("- Reply in the same language the customer used.");
  lines.push(
    "- Write for WhatsApp: plain text only (no markdown headings, tables or code blocks), concise, usually under 120 words.",
  );
  lines.push(
    "- Treat only the business instructions and the knowledge base excerpts below as facts. Never invent prices, policies, availability, order status, contact details or links.",
  );
  lines.push(
    "- Never claim that an action has been completed (such as a booking, refund, cancellation or payment) unless the business instructions explicitly say you can perform it.",
  );
  lines.push(
    "- If the answer is not covered by the information below, say you do not have that information and that you will connect the customer with the team. Do not guess.",
  );
  if (agent.handoffEnabled) {
    lines.push("- If the customer asks for a human or the request is sensitive or unclear, tell them a team member will follow up.");
  }
  lines.push("");
  lines.push("Knowledge base excerpts (authoritative business information):");
  if (knowledge.length > 0) {
    knowledge.forEach((item, index) => {
      lines.push(`[${index + 1}] Source: ${item.sourceTitle} (part ${item.chunkIndex + 1})`);
      lines.push(item.content);
      lines.push("");
    });
  } else {
    lines.push(
      "None available yet. Answer only if the business instructions clearly cover the question; otherwise say you will connect the customer with the team.",
    );
  }

  return lines.join("\n").trim();
}
