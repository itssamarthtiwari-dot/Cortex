import { z } from "zod";
import { route } from "@/lib/api/handler";
import { readJson, readQuery } from "@/lib/api/validation";
import { json } from "@/lib/api/response";
import { serializeMessage } from "@/lib/api/serializers";
import { requireWorkspace } from "@/lib/auth/guards";
import {
  listMessagesForConversation,
  sendHumanReply,
} from "@/lib/conversations/service";
import { enforceRateLimit } from "@/lib/security/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { workspaceId: string; conversationId: string };

const querySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  before: z.string().trim().min(1).max(120).optional(),
});

export const GET = route<Params>(async (req, { params }) => {
  const ctx = await requireWorkspace(req, params.workspaceId, "member");
  const query = readQuery(req, querySchema);
  const messages = await listMessagesForConversation({
    workspaceId: ctx.workspace.id,
    conversationId: params.conversationId,
    limit: query.limit,
    before: query.before,
  });
  return json({ messages: messages.map(serializeMessage) });
});

const sendSchema = z.object({
  body: z
    .string()
    .trim()
    .min(1, "Message cannot be empty.")
    .max(4096, "WhatsApp messages can be at most 4096 characters."),
});

/** Human reply from the dashboard. Sends through the workspace's WhatsApp number. */
export const POST = route<Params>(async (req, { params }) => {
  const ctx = await requireWorkspace(req, params.workspaceId, "member");
  enforceRateLimit(
    `message-send:${ctx.user.id}`,
    60,
    60 * 1000,
    "You're sending messages very quickly. Please slow down.",
  );
  const input = await readJson(req, sendSchema);
  const message = await sendHumanReply({
    workspaceId: ctx.workspace.id,
    conversationId: params.conversationId,
    userId: ctx.user.id,
    body: input.body,
  });
  return json({ message: serializeMessage(message) }, { status: 201 });
});
