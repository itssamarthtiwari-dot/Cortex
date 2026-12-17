import { and, eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import {
  agentConfigs,
  whatsappConnections,
  type AgentConfigRow,
} from "@/lib/db/schema";
import { Errors } from "@/lib/api/errors";
import { serializeAgent, type AgentConfigDto } from "@/lib/api/serializers";
import { recordAudit } from "@/lib/audit";
import { createChatCompletion, recordAiUsage, type AiResult } from "@/lib/ai/provider";
import { retrieveChunks } from "@/lib/knowledge/retrieval";
import {
  DEFAULT_AGENT_INSTRUCTIONS,
  DEFAULT_AGENT_NAME,
  DEFAULT_AGENT_TONE,
  normalizeKeywords,
  type AgentTone,
} from "./defaults";
import { buildSystemPrompt } from "./prompt";

export type AgentUpdateInput = {
  name?: string;
  tone?: AgentTone;
  instructions?: string;
  enabled?: boolean;
  handoffEnabled?: boolean;
  handoffKeywords?: string[];
};

/** Returns the workspace's agent config, self-healing the default row if missing. */
export async function getAgentConfigRow(workspaceId: string): Promise<AgentConfigRow> {
  const db = getDb();
  const rows = await db
    .select()
    .from(agentConfigs)
    .where(eq(agentConfigs.workspaceId, workspaceId))
    .limit(1);
  if (rows[0]) return rows[0];

  await db
    .insert(agentConfigs)
    .values({
      workspaceId,
      name: DEFAULT_AGENT_NAME,
      tone: DEFAULT_AGENT_TONE,
      instructions: DEFAULT_AGENT_INSTRUCTIONS,
      enabled: false,
      handoffEnabled: true,
      handoffKeywords: "[]",
    })
    .onConflictDoNothing();

  const again = await db
    .select()
    .from(agentConfigs)
    .where(eq(agentConfigs.workspaceId, workspaceId))
    .limit(1);
  if (!again[0]) {
    throw Errors.notFound("Agent configuration not found.");
  }
  return again[0];
}

export async function getAgentConfig(workspaceId: string): Promise<AgentConfigDto> {
  return serializeAgent(await getAgentConfigRow(workspaceId), workspaceId);
}

export async function workspaceHasWhatsAppConnection(workspaceId: string): Promise<boolean> {
  const rows = await getDb()
    .select({ id: whatsappConnections.id })
    .from(whatsappConnections)
    .where(
      and(
        eq(whatsappConnections.workspaceId, workspaceId),
        eq(whatsappConnections.status, "connected"),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/**
 * Applies a partial agent configuration update. Activating the agent requires
 * a connected WhatsApp channel. Editing identity fields marks the config as
 * customized (first setup step).
 */
export async function updateAgentConfig(input: {
  workspaceId: string;
  userId: string;
  changes: AgentUpdateInput;
}): Promise<AgentConfigDto> {
  const { workspaceId, userId, changes } = input;
  const current = await getAgentConfigRow(workspaceId);
  const now = new Date();

  if (changes.enabled === true && !(await workspaceHasWhatsAppConnection(workspaceId))) {
    throw Errors.conflict(
      "WHATSAPP_NOT_CONNECTED",
      "Connect a WhatsApp Business number before activating your agent.",
    );
  }

  const updates: Partial<typeof agentConfigs.$inferInsert> = {
    updatedAt: now,
    updatedBy: userId,
  };
  const changed: string[] = [];

  if (changes.name !== undefined && changes.name !== current.name) {
    updates.name = changes.name;
    changed.push("name");
  }
  if (changes.tone !== undefined && changes.tone !== current.tone) {
    updates.tone = changes.tone;
    changed.push("tone");
  }
  if (changes.instructions !== undefined && changes.instructions !== current.instructions) {
    updates.instructions = changes.instructions;
    changed.push("instructions");
  }
  if (changes.enabled !== undefined && changes.enabled !== current.enabled) {
    updates.enabled = changes.enabled;
    changed.push("enabled");
  }
  if (changes.handoffEnabled !== undefined && changes.handoffEnabled !== current.handoffEnabled) {
    updates.handoffEnabled = changes.handoffEnabled;
    changed.push("handoffEnabled");
  }
  if (changes.handoffKeywords !== undefined) {
    const normalized = normalizeKeywords(changes.handoffKeywords);
    const previous = serializeAgent(current, workspaceId).handoffKeywords;
    if (JSON.stringify(normalized) !== JSON.stringify(previous)) {
      updates.handoffKeywords = JSON.stringify(normalized);
      changed.push("handoffKeywords");
    }
  }

  // The first successful edit through the API (any field) marks the config as
  // customized, which completes the "agent configured" setup step.
  if (!current.customizedAt) {
    updates.customizedAt = now;
  }

  await getDb().update(agentConfigs).set(updates).where(eq(agentConfigs.workspaceId, workspaceId));

  if (changed.length > 0) {
    await recordAudit({
      workspaceId,
      actorUserId: userId,
      action: "agent.updated",
      targetType: "agent",
      targetId: workspaceId,
      metadata: { changed },
    });
  }

  return serializeAgent(await getAgentConfigRow(workspaceId), workspaceId);
}

export type AgentPreviewResult = {
  reply: string;
  model: string;
  provider: string;
  usage: AiResult["usage"];
  sources: { sourceId: string; sourceTitle: string; chunkIndex: number }[];
};

/**
 * Generates a real AI reply for the dashboard "test" action. It never creates
 * messages or sends anything over WhatsApp.
 */
export async function previewAgentReply(input: {
  workspaceId: string;
  message: string;
}): Promise<AgentPreviewResult> {
  const agent = await getAgentConfigRow(input.workspaceId);
  const knowledge = await retrieveChunks(input.workspaceId, input.message, 4);
  const systemPrompt = buildSystemPrompt({ agent, knowledge });
  const result = await createChatCompletion([
    { role: "system", content: systemPrompt },
    { role: "user", content: input.message },
  ]);
  await recordAiUsage({ workspaceId: input.workspaceId, result });

  const seen = new Set<string>();
  const sources: AgentPreviewResult["sources"] = [];
  for (const chunk of knowledge) {
    const key = `${chunk.sourceId}:${chunk.chunkIndex}`;
    if (seen.has(key)) continue;
    seen.add(key);
    sources.push({
      sourceId: chunk.sourceId,
      sourceTitle: chunk.sourceTitle,
      chunkIndex: chunk.chunkIndex,
    });
  }

  return {
    reply: result.content,
    model: result.model,
    provider: result.provider,
    usage: result.usage,
    sources,
  };
}
