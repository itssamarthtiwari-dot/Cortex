import type {
  AgentConfigRow,
  ContactRow,
  ConversationRow,
  KnowledgeSourceRow,
  MessageRow,
  User,
  Workspace,
} from "@/lib/db/schema";
import type { Role } from "@/lib/auth/guards";
import { AGENT_TONES, DEFAULT_AGENT_INSTRUCTIONS, DEFAULT_AGENT_NAME, DEFAULT_AGENT_TONE, isAgentTone, toneLabel, type AgentTone } from "@/lib/agent/defaults";

export type UserDto = {
  id: string;
  name: string;
  email: string;
  createdAt: string;
};

export type WorkspaceDto = {
  id: string;
  name: string;
  plan: "free";
  role: Role;
  createdAt: string;
  updatedAt: string;
};

export type AgentConfigDto = {
  workspaceId: string;
  name: string;
  tone: AgentTone;
  toneLabel: string;
  instructions: string;
  enabled: boolean;
  handoffEnabled: boolean;
  handoffKeywords: string[];
  customizedAt: string | null;
  updatedAt: string;
};

export type ContactDto = {
  id: string;
  waId: string;
  name: string | null;
};

export type MessageDto = {
  id: string;
  conversationId: string;
  direction: "inbound" | "outbound";
  role: "customer" | "assistant" | "human";
  body: string;
  status: "received" | "queued" | "sending" | "sent" | "delivered" | "read" | "failed";
  providerMessageId: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  aiGenerated: boolean;
  createdAt: string;
  updatedAt: string;
};

export type ConversationDto = {
  id: string;
  contact: ContactDto;
  status: "open" | "needs_human" | "resolved";
  aiEnabled: boolean;
  handoffReason: string | null;
  lastMessagePreview: string | null;
  lastMessageAt: string | null;
  unreadCount: number;
  createdAt: string;
  updatedAt: string;
};

export type KnowledgeSourceDto = {
  id: string;
  type: "text" | "faq" | "url" | "file";
  title: string;
  sourceUrl: string | null;
  originalFilename: string | null;
  mimeType: string | null;
  status: "pending" | "processing" | "ready" | "failed";
  errorMessage: string | null;
  chunkCount: number;
  contentPreview: string;
  createdAt: string;
  updatedAt: string;
};

export type MemberDto = {
  id: string;
  userId: string;
  name: string;
  email: string;
  role: string;
  createdAt: string;
};

export function serializeUser(row: User): UserDto {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    createdAt: row.createdAt.toISOString(),
  };
}

export function serializeMember(row: {
  id: string;
  userId: string;
  name: string;
  email: string;
  role: string;
  createdAt: Date;
}): MemberDto {
  return {
    id: row.id,
    userId: row.userId,
    name: row.name,
    email: row.email,
    role: row.role,
    createdAt: row.createdAt.toISOString(),
  };
}

export function serializeWorkspace(row: Workspace, role: Role): WorkspaceDto {
  return {
    id: row.id,
    name: row.name,
    plan: "free",
    role,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function parseKeywordList(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((item): item is string => typeof item === "string");
    }
  } catch {
    // Fall through to empty list on corrupt data.
  }
  return [];
}

export function serializeAgent(row: AgentConfigRow | null, workspaceId: string): AgentConfigDto {
  const tone: AgentTone = row && isAgentTone(row.tone) ? row.tone : DEFAULT_AGENT_TONE;
  return {
    workspaceId,
    name: row?.name ?? DEFAULT_AGENT_NAME,
    tone,
    toneLabel: toneLabel(tone),
    instructions: row?.instructions ?? DEFAULT_AGENT_INSTRUCTIONS,
    enabled: row?.enabled ?? false,
    handoffEnabled: row?.handoffEnabled ?? true,
    handoffKeywords: row ? parseKeywordList(row.handoffKeywords) : [],
    customizedAt: row?.customizedAt ? row.customizedAt.toISOString() : null,
    updatedAt: (row?.updatedAt ?? new Date()).toISOString(),
  };
}

export function serializeContact(row: ContactRow): ContactDto {
  return { id: row.id, waId: row.waId, name: row.profileName };
}

export function serializeMessage(row: MessageRow): MessageDto {
  return {
    id: row.id,
    conversationId: row.conversationId,
    direction: row.direction,
    role: row.role === "system" ? "assistant" : row.role,
    body: row.body,
    status: row.status,
    providerMessageId: row.providerMessageId,
    errorCode: row.errorCode,
    errorMessage: row.errorMessage,
    aiGenerated: row.aiGenerated,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function serializeConversation(row: ConversationRow, contact: ContactRow): ConversationDto {
  return {
    id: row.id,
    contact: serializeContact(contact),
    status: row.status,
    aiEnabled: row.aiEnabled,
    handoffReason: row.handoffReason,
    lastMessagePreview: row.lastMessagePreview,
    lastMessageAt: row.lastMessageAt ? row.lastMessageAt.toISOString() : null,
    unreadCount: row.unreadCount,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function makeContentPreview(rawText: string, maxLength = 200): string {
  const collapsed = rawText.replace(/\s+/g, " ").trim();
  if (collapsed.length <= maxLength) return collapsed;
  return `${collapsed.slice(0, maxLength).trimEnd()}…`;
}

export function serializeKnowledgeSource(row: KnowledgeSourceRow): KnowledgeSourceDto {
  return {
    id: row.id,
    type: row.type,
    title: row.title,
    sourceUrl: row.sourceUrl,
    originalFilename: row.originalFilename,
    mimeType: row.mimeType,
    status: row.status,
    errorMessage: row.errorMessage,
    chunkCount: row.chunkCount,
    contentPreview: makeContentPreview(row.rawText),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export const AGENT_TONE_VALUES = AGENT_TONES;
