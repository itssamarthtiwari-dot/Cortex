import { route } from "@/lib/api/handler";
import { json } from "@/lib/api/response";
import { serializeConversation } from "@/lib/api/serializers";
import { requireWorkspace } from "@/lib/auth/guards";
import { findConversation, markConversationRead } from "@/lib/conversations/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { workspaceId: string; conversationId: string };

export const POST = route<Params>(async (req, { params }) => {
  const ctx = await requireWorkspace(req, params.workspaceId, "member");
  const conversation = await markConversationRead(ctx.workspace.id, params.conversationId);
  const { contact } = await findConversation(ctx.workspace.id, params.conversationId);
  return json({ conversation: serializeConversation(conversation, contact) });
});
