import { and, asc, count, eq, ne } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import {
  agentConfigs,
  aiUsage,
  auditLogs,
  contacts,
  conversations,
  jobs,
  knowledgeChunks,
  knowledgeSources,
  messages,
  webhookEvents,
  whatsappConnections,
  workspaceMembers,
  workspaces,
  type AgentConfigRow,
  type Workspace,
} from "@/lib/db/schema";
import type { Role } from "@/lib/auth/guards";
import { newId } from "@/lib/ids";
import {
  DEFAULT_AGENT_INSTRUCTIONS,
  DEFAULT_AGENT_NAME,
  DEFAULT_AGENT_TONE,
} from "@/lib/agent/defaults";

export const MAX_WORKSPACES_PER_USER = 20;

export type UserWorkspace = { workspace: Workspace; role: Role };

function toRole(value: string): Role {
  return value === "owner" || value === "admin" ? value : "member";
}

export async function listUserWorkspaces(userId: string): Promise<UserWorkspace[]> {
  const rows = await getDb()
    .select({ workspace: workspaces, role: workspaceMembers.role })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaceMembers.workspaceId, workspaces.id))
    .where(eq(workspaceMembers.userId, userId))
    .orderBy(asc(workspaceMembers.createdAt));

  return rows.map((row) => ({ workspace: row.workspace, role: toRole(row.role) }));
}

export async function countUserWorkspaces(userId: string): Promise<number> {
  const rows = await getDb()
    .select({ value: count() })
    .from(workspaceMembers)
    .where(eq(workspaceMembers.userId, userId));
  return Number(rows[0]?.value ?? 0);
}

/**
 * Creates a workspace with the creator as owner, a default agent config and
 * nothing else (no fake connections or conversations).
 */
export async function createWorkspaceForUser(input: {
  userId: string;
  name: string;
  createdBy?: string;
}): Promise<UserWorkspace> {
  const db = getDb();
  const workspaceId = newId("ws");
  const now = new Date();

  await db.transaction(async (tx) => {
    await tx.insert(workspaces).values({
      id: workspaceId,
      name: input.name,
      plan: "free",
      createdBy: input.createdBy ?? input.userId,
      createdAt: now,
      updatedAt: now,
    });
    await tx.insert(workspaceMembers).values({
      id: newId("wsm"),
      workspaceId,
      userId: input.userId,
      role: "owner",
      createdAt: now,
    });
    await tx.insert(agentConfigs).values({
      workspaceId,
      name: DEFAULT_AGENT_NAME,
      tone: DEFAULT_AGENT_TONE,
      instructions: DEFAULT_AGENT_INSTRUCTIONS,
      enabled: false,
      handoffEnabled: true,
      handoffKeywords: "[]",
      updatedAt: now,
      updatedBy: input.userId,
    });
  });

  const [workspace] = await db.select().from(workspaces).where(eq(workspaces.id, workspaceId)).limit(1);
  return { workspace, role: "owner" };
}

export type SetupStepKey = "agentConfigured" | "knowledgeReady" | "whatsappConnected" | "agentEnabled";

export type WorkspaceDetail = {
  setup: {
    steps: { key: SetupStepKey; completed: boolean }[];
    completedSteps: number;
    totalSteps: 4;
  };
  counts: { knowledgeSources: number; conversations: number };
};

export async function getWorkspaceDetail(workspaceId: string): Promise<WorkspaceDetail> {
  const db = getDb();
  const [agentRows, connectionRows, readySourceRows, conversationRows] = await Promise.all([
    db
      .select()
      .from(agentConfigs)
      .where(eq(agentConfigs.workspaceId, workspaceId))
      .limit(1) as Promise<AgentConfigRow[]>,
    db
      .select({ id: whatsappConnections.id })
      .from(whatsappConnections)
      .where(and(eq(whatsappConnections.workspaceId, workspaceId), eq(whatsappConnections.status, "connected")))
      .limit(1),
    db
      .select({ value: count() })
      .from(knowledgeSources)
      .where(and(eq(knowledgeSources.workspaceId, workspaceId), eq(knowledgeSources.status, "ready"))),
    db
      .select({ value: count() })
      .from(conversations)
      .where(eq(conversations.workspaceId, workspaceId)),
  ]);

  const agent = agentRows[0] ?? null;
  const knowledgeCount = Number(readySourceRows[0]?.value ?? 0);
  const steps: { key: SetupStepKey; completed: boolean }[] = [
    { key: "agentConfigured", completed: Boolean(agent?.customizedAt) },
    { key: "knowledgeReady", completed: knowledgeCount > 0 },
    { key: "whatsappConnected", completed: connectionRows.length > 0 },
    { key: "agentEnabled", completed: Boolean(agent?.enabled) },
  ];

  return {
    setup: {
      steps,
      completedSteps: steps.filter((step) => step.completed).length,
      totalSteps: 4,
    },
    counts: {
      knowledgeSources: knowledgeCount,
      conversations: Number(conversationRows[0]?.value ?? 0),
    },
  };
}

/**
 * Deletes a workspace and every row that belongs to it, in FK-safe order.
 * Child tables are deleted explicitly so cleanup does not depend on SQLite's
 * optional foreign-key enforcement being enabled on the connection.
 */
export async function deleteWorkspaceCascade(workspaceId: string): Promise<void> {
  const db = getDb();
  await db.transaction(async (tx) => {
    await tx.delete(aiUsage).where(eq(aiUsage.workspaceId, workspaceId));
    await tx.delete(messages).where(eq(messages.workspaceId, workspaceId));
    await tx.delete(conversations).where(eq(conversations.workspaceId, workspaceId));
    await tx.delete(contacts).where(eq(contacts.workspaceId, workspaceId));
    await tx.delete(knowledgeChunks).where(eq(knowledgeChunks.workspaceId, workspaceId));
    await tx.delete(knowledgeSources).where(eq(knowledgeSources.workspaceId, workspaceId));
    await tx.delete(jobs).where(eq(jobs.workspaceId, workspaceId));
    await tx.delete(auditLogs).where(eq(auditLogs.workspaceId, workspaceId));
    await tx.delete(webhookEvents).where(eq(webhookEvents.workspaceId, workspaceId));
    await tx.delete(whatsappConnections).where(eq(whatsappConnections.workspaceId, workspaceId));
    await tx.delete(agentConfigs).where(eq(agentConfigs.workspaceId, workspaceId));
    await tx.delete(workspaceMembers).where(eq(workspaceMembers.workspaceId, workspaceId));
    await tx.delete(workspaces).where(eq(workspaces.id, workspaceId));
  });
}

export async function countOtherOwnedWorkspaces(userId: string, excludeWorkspaceId: string): Promise<number> {
  const rows = await getDb()
    .select({ value: count() })
    .from(workspaceMembers)
    .where(
      and(
        eq(workspaceMembers.userId, userId),
        eq(workspaceMembers.role, "owner"),
        ne(workspaceMembers.workspaceId, excludeWorkspaceId),
      ),
    );
  return Number(rows[0]?.value ?? 0);
}
