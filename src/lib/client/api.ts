export class CortexApiError extends Error {
  code: string;
  status: number;
  details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "CortexApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !(init.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const response = await fetch(path, {
    ...init,
    headers,
    credentials: "same-origin",
    cache: "no-store",
  });

  if (response.status === 204) return undefined as T;
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const error = data?.error;
    throw new CortexApiError(
      response.status,
      typeof error?.code === "string" ? error.code : "REQUEST_FAILED",
      typeof error?.message === "string" ? error.message : "The request could not be completed.",
      error?.details,
    );
  }
  return data as T;
}

const json = (method: string, body?: unknown): RequestInit => ({
  method,
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});

export type Workspace = {
  id: string;
  name: string;
  plan: "free";
  role: "owner" | "admin" | "member";
  createdAt: string;
  updatedAt: string;
};

export type AgentConfig = {
  workspaceId: string;
  name: string;
  tone: "friendly_professional" | "warm_conversational" | "clear_concise" | "formal_informative";
  toneLabel: string;
  instructions: string;
  enabled: boolean;
  handoffEnabled: boolean;
  handoffKeywords: string[];
  customizedAt: string | null;
  updatedAt: string;
};

export type KnowledgeSource = {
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

export type Conversation = {
  id: string;
  contact: { id: string; waId: string; name: string | null };
  status: "open" | "needs_human" | "resolved";
  aiEnabled: boolean;
  handoffReason: string | null;
  lastMessagePreview: string | null;
  lastMessageAt: string | null;
  unreadCount: number;
  createdAt: string;
  updatedAt: string;
};

export type Message = {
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

const ws = (id: string) => `/api/workspaces/${encodeURIComponent(id)}`;
const conv = (workspaceId: string, conversationId: string) =>
  `${ws(workspaceId)}/conversations/${encodeURIComponent(conversationId)}`;

export const cortexApi = {
  session: () => request<{ authenticated: boolean; user: { id: string; name: string; email: string } | null; workspaces: Workspace[] }>("/api/auth/session"),
  workspaces: () => request<{ workspaces: Workspace[] }>("/api/workspaces"),
  workspace: (id: string) => request<{ workspace: Workspace; setup: { steps: Array<{ key: string; completed: boolean }>; completedSteps: number; totalSteps: number }; counts: { knowledgeSources: number; conversations: number } }>(ws(id)),
  updateWorkspace: (id: string, body: { name: string }) => request<{ workspace: Workspace }>(ws(id), json("PATCH", body)),
  agent: (id: string) => request<{ agent: AgentConfig }>(`${ws(id)}/agent`),
  updateAgent: (id: string, body: Partial<Pick<AgentConfig, "name" | "tone" | "instructions" | "enabled" | "handoffEnabled" | "handoffKeywords">>) =>
    request<{ agent: AgentConfig }>(`${ws(id)}/agent`, json("PATCH", body)),
  testAgent: (id: string, message: string) => request<{ reply: string; model: string; provider: string; usage: { promptTokens: number; completionTokens: number; totalTokens: number }; sources: Array<{ sourceId: string; sourceTitle: string; chunkIndex: number }> }>(`${ws(id)}/agent/test`, json("POST", { message })),
  analytics: (id: string, days = 7) => request<{ totals: { conversationsStarted: number; peopleReached: number; inboundMessages: number; aiRepliesSent: number; humanRepliesSent: number }; conversations: { total: number; open: number; needsHuman: number; resolved: number; resolutionRate: number | null }; daily: Array<{ date: string; conversationsStarted: number; inboundMessages: number; aiRepliesSent: number; humanRepliesSent: number }> }>(`${ws(id)}/analytics?days=${days}`),
  conversations: (id: string, status?: Conversation["status"], search?: string) => {
    const params = new URLSearchParams({ limit: "50" });
    if (status) params.set("status", status);
    if (search) params.set("search", search);
    return request<{ conversations: Conversation[]; pagination: { limit: number; offset: number; total: number } }>(`${ws(id)}/conversations?${params}`);
  },
  conversation: (id: string, conversationId: string) => request<{ conversation: Conversation; contact: Conversation["contact"]; messages: Message[] }>(conv(id, conversationId)),
  sendReply: (id: string, conversationId: string, body: string) => request<{ message: Message }>(`${conv(id, conversationId)}/messages`, json("POST", { body })),
  setConversation: (id: string, conversationId: string, body: { status?: Conversation["status"]; aiEnabled?: boolean }) => request<{ conversation: Conversation }>(conv(id, conversationId), json("PATCH", body)),
  markRead: (id: string, conversationId: string) => request<{ conversation: Conversation }>(`${conv(id, conversationId)}/read`, json("POST")),
  knowledge: (id: string) => request<{ sources: KnowledgeSource[] }>(`${ws(id)}/knowledge`),
  addText: (id: string, title: string, content: string) => request<{ source: KnowledgeSource }>(`${ws(id)}/knowledge`, json("POST", { type: "text", title, content })),
  addUrl: (id: string, url: string, title?: string) => request<{ source: KnowledgeSource }>(`${ws(id)}/knowledge`, json("POST", { type: "url", url, ...(title ? { title } : {}) })),
  uploadFile: (id: string, file: File) => {
    const form = new FormData();
    form.append("file", file);
    return request<{ source: KnowledgeSource }>(`${ws(id)}/knowledge/file`, { method: "POST", body: form });
  },
  deleteKnowledge: (id: string, sourceId: string) => request<void>(`${ws(id)}/knowledge/${encodeURIComponent(sourceId)}`, { method: "DELETE" }),
  whatsapp: (id: string) => request<{ platform: { configured: boolean; embeddedSignupReady: boolean; webhookVerificationReady: boolean; missing: string[]; appId: string | null; configId: string | null; apiVersion: string }; connection: { status: string; displayPhoneNumber: string; verifiedName: string | null; connectedAt: string } | null }>(`${ws(id)}/whatsapp`),
  connectWhatsApp: (id: string, body: { code: string; wabaId: string; phoneNumberId: string }) => request<{ connection: unknown }>(`${ws(id)}/whatsapp/connect`, json("POST", body)),
  disconnectWhatsApp: (id: string) => request<{ connection: null; agentEnabled: false }>(`${ws(id)}/whatsapp/disconnect`, json("POST")),
};
