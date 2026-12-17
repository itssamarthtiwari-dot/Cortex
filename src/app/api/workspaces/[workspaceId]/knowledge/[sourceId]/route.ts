import { and, asc, eq } from "drizzle-orm";
import { route } from "@/lib/api/handler";
import { json, noContent } from "@/lib/api/response";
import { serializeKnowledgeSource } from "@/lib/api/serializers";
import { requireWorkspace } from "@/lib/auth/guards";
import { recordAudit } from "@/lib/audit";
import { getDb } from "@/lib/db/client";
import { knowledgeChunks } from "@/lib/db/schema";
import { deleteSource, getSourceRow } from "@/lib/knowledge/ingest";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { workspaceId: string; sourceId: string };

export const GET = route<Params>(async (req, { params }) => {
  const ctx = await requireWorkspace(req, params.workspaceId, "member");
  const source = await getSourceRow(ctx.workspace.id, params.sourceId);
  const chunks = await getDb()
    .select({
      chunkIndex: knowledgeChunks.chunkIndex,
      content: knowledgeChunks.content,
      charCount: knowledgeChunks.charCount,
    })
    .from(knowledgeChunks)
    .where(
      and(
        eq(knowledgeChunks.sourceId, source.id),
        eq(knowledgeChunks.workspaceId, ctx.workspace.id),
      ),
    )
    .orderBy(asc(knowledgeChunks.chunkIndex))
    .limit(200);

  return json({
    source: serializeKnowledgeSource(source),
    chunks: chunks.map((chunk) => ({
      index: chunk.chunkIndex,
      content: chunk.content,
      charCount: chunk.charCount,
    })),
  });
});

export const DELETE = route<Params>(async (req, { params }) => {
  const ctx = await requireWorkspace(req, params.workspaceId, "admin");
  await deleteSource(ctx.workspace.id, params.sourceId);
  await recordAudit({
    workspaceId: ctx.workspace.id,
    actorUserId: ctx.user.id,
    action: "knowledge.deleted",
    targetType: "knowledge_source",
    targetId: params.sourceId,
  });
  return noContent();
});
