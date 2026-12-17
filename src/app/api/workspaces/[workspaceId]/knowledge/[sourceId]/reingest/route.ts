import { route } from "@/lib/api/handler";
import { json } from "@/lib/api/response";
import { serializeKnowledgeSource } from "@/lib/api/serializers";
import { requireWorkspace } from "@/lib/auth/guards";
import { recordAudit } from "@/lib/audit";
import { getSourceRow, reingestSource } from "@/lib/knowledge/ingest";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { workspaceId: string; sourceId: string };

export const POST = route<Params>(async (req, { params }) => {
  const ctx = await requireWorkspace(req, params.workspaceId, "admin");
  const source = await getSourceRow(ctx.workspace.id, params.sourceId);
  const refreshed = await reingestSource(source);
  await recordAudit({
    workspaceId: ctx.workspace.id,
    actorUserId: ctx.user.id,
    action: "knowledge.reingested",
    targetType: "knowledge_source",
    targetId: source.id,
    metadata: { status: refreshed.status },
  });
  return json({ source: serializeKnowledgeSource(refreshed) });
});
