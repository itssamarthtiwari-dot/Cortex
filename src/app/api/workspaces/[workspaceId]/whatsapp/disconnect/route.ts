import { route } from "@/lib/api/handler";
import { json } from "@/lib/api/response";
import { requireWorkspace } from "@/lib/auth/guards";
import { disconnectWorkspaceWhatsApp } from "@/lib/whatsapp/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { workspaceId: string };

export const POST = route<Params>(async (req, { params }) => {
  const ctx = await requireWorkspace(req, params.workspaceId, "admin");
  const state = await disconnectWorkspaceWhatsApp({
    workspaceId: ctx.workspace.id,
    userId: ctx.user.id,
  });
  return json({ connection: state.connection, agentEnabled: false });
});
