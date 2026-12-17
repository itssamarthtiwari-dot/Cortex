import { route } from "@/lib/api/handler";
import { json } from "@/lib/api/response";
import { requireWorkspace } from "@/lib/auth/guards";
import { getWhatsAppState } from "@/lib/whatsapp/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { workspaceId: string };

/** Platform readiness (env names only) + the workspace connection, if any. */
export const GET = route<Params>(async (req, { params }) => {
  const ctx = await requireWorkspace(req, params.workspaceId, "member");
  return json(await getWhatsAppState(ctx.workspace.id));
});
