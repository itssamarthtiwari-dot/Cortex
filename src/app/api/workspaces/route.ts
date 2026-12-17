import { z } from "zod";
import { route } from "@/lib/api/handler";
import { readJson } from "@/lib/api/validation";
import { json } from "@/lib/api/response";
import { Errors } from "@/lib/api/errors";
import { workspaceNameSchema } from "@/lib/api/schemas";
import { serializeWorkspace } from "@/lib/api/serializers";
import { requireUser } from "@/lib/auth/guards";
import { recordAudit } from "@/lib/audit";
import {
  MAX_WORKSPACES_PER_USER,
  countUserWorkspaces,
  createWorkspaceForUser,
  listUserWorkspaces,
} from "@/lib/workspaces/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req) => {
  const { user } = await requireUser(req);
  const memberships = await listUserWorkspaces(user.id);
  return json({
    workspaces: memberships.map((membership) =>
      serializeWorkspace(membership.workspace, membership.role),
    ),
  });
});

const createSchema = z.object({ name: workspaceNameSchema });

export const POST = route(async (req) => {
  const { user } = await requireUser(req);
  const input = await readJson(req, createSchema);

  if ((await countUserWorkspaces(user.id)) >= MAX_WORKSPACES_PER_USER) {
    throw Errors.conflict(
      "WORKSPACE_LIMIT_REACHED",
      `You can belong to at most ${MAX_WORKSPACES_PER_USER} workspaces.`,
    );
  }

  const { workspace } = await createWorkspaceForUser({ userId: user.id, name: input.name });
  await recordAudit({
    workspaceId: workspace.id,
    actorUserId: user.id,
    action: "workspace.created",
    targetType: "workspace",
    targetId: workspace.id,
  });
  return json({ workspace: serializeWorkspace(workspace, "owner") }, { status: 201 });
});
