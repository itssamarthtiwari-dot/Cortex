import { z } from "zod";
import { route } from "@/lib/api/handler";
import { readJson } from "@/lib/api/validation";
import { json } from "@/lib/api/response";
import {
  serializeContact,
  serializeConversation,
  serializeMessage,
} from "@/lib/api/serializers";
import { requireWorkspace } from "@/lib/auth/guards";
import {
  findConversation,
  listConversationMessageRows,
  updateConversation,
} from "@/lib/conversations/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { workspaceId: string; conversationId: string };

export const GET = route<Params>(async (req, { params }) => {
  const ctx = await requireWorkspace(req, params.workspaceId, "member");
  const { conversation, contact } = await findConversation(ctx.workspace.id, params.conversationId);
  const messages = await listConversationMessageRows(ctx.workspace.id, conversation.id, 100);
  return json({
    conversation: serializeConversation(conversation, contact),
    contact: serializeContact(contact),
    messages: messages.map(serializeMessage),
  });
});

const patchSchema = z
  .object({
    status: z.enum(["open", "needs_human", "resolved"]).optional(),
    aiEnabled: z.boolean().optional(),
  })
  .refine((value) => value.status !== undefined || value.aiEnabled !== undefined, {
    message: "Provide status or aiEnabled to update.",
  });

export const PATCH = route<Params>(async (req, { params }) => {
  const ctx = await requireWorkspace(req, params.workspaceId, "member");
  const input = await readJson(req, patchSchema);
  const updated = await updateConversation({
    workspaceId: ctx.workspace.id,
    conversationId: params.conversationId,
    userId: ctx.user.id,
    status: input.status,
    aiEnabled: input.aiEnabled,
  });
  const { contact } = await findConversation(ctx.workspace.id, params.conversationId);
  return json({ conversation: serializeConversation(updated, contact) });
});
