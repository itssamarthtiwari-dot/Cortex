import { eq } from "drizzle-orm";
import { z } from "zod";
import { route } from "@/lib/api/handler";
import { readJson } from "@/lib/api/validation";
import { json, noContent } from "@/lib/api/response";
import { Errors } from "@/lib/api/errors";
import { workspaceNameSchema } from "@/lib/api/schemas";
import { serializeWorkspace } from "@/lib/api/serializers";
import { requireWorkspace } from "@/lib/auth/guards";
import { recordAudit } from "@/lib/audit";
import { getDb } from "@/lib/db/client";
import { workspaces } from "@/lib/db/schema";
import { deleteWorkspaceCascade, getWorkspaceDetail } from "@/lib/workspaces/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { workspaceId: string };

export const GET = route<Params>(async (req, { params }) => {
  const ctx = await requireWorkspace(req, params.workspaceId, "member");
  const detail = await getWorkspaceDetail(ctx.workspace.id);
  return json({
    workspace: serializeWorkspace(ctx.workspace, ctx.role),
    setup: detail.setup,
    counts: detail.counts,
  });
});

const patchSchema = z.object({ name: workspaceNameSchema });

export const PATCH = route<Params>(async (req, { params }) => {
  const ctx = await requireWorkspace(req, params.workspaceId, "admin");
  const input = await readJson(req, patchSchema);
  const db = getDb();
  const now = new Date();
  await db
    .update(workspaces)
    .set({ name: input.name, updatedAt: now })
    .where(eq(workspaces.id, ctx.workspace.id));
  const [updated] = await db.select().from(workspaces).where(eq(workspaces.id, ctx.workspace.id)).limit(1);
  if (!updated) throw Errors.notFound("Workspace not found.");
  await recordAudit({
    workspaceId: ctx.workspace.id,
    actorUserId: ctx.user.id,
    action: "workspace.updated",
    targetType: "workspace",
    targetId: ctx.workspace.id,
    metadata: { fields: ["name"] },
  });
  return json({ workspace: serializeWorkspace(updated, ctx.role) });
});

export const DELETE = route<Params>(async (req, { params }) => {
  const ctx = await requireWorkspace(req, params.workspaceId, "owner");
  await deleteWorkspaceCascade(ctx.workspace.id);
  await recordAudit({
    workspaceId: null,
    actorUserId: ctx.user.id,
    action: "workspace.deleted",
    targetType: "workspace",
    targetId: ctx.workspace.id,
    metadata: { name: ctx.workspace.name },
  });
  return noContent();
});
