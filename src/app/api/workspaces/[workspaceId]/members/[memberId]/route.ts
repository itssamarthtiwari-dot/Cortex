import { and, count, eq } from "drizzle-orm";
import { z } from "zod";
import { route } from "@/lib/api/handler";
import { readJson } from "@/lib/api/validation";
import { json, noContent } from "@/lib/api/response";
import { AppError, Errors } from "@/lib/api/errors";
import { memberRoleSchema } from "@/lib/api/schemas";
import { serializeMember } from "@/lib/api/serializers";
import { requireWorkspace, type Role } from "@/lib/auth/guards";
import { recordAudit } from "@/lib/audit";
import { getDb } from "@/lib/db/client";
import { users, workspaceMembers } from "@/lib/db/schema";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { workspaceId: string; memberId: string };

async function loadMember(workspaceId: string, memberId: string) {
  const rows = await getDb()
    .select({
      id: workspaceMembers.id,
      userId: workspaceMembers.userId,
      role: workspaceMembers.role,
      createdAt: workspaceMembers.createdAt,
      name: users.name,
      email: users.email,
    })
    .from(workspaceMembers)
    .innerJoin(users, eq(workspaceMembers.userId, users.id))
    .where(and(eq(workspaceMembers.id, memberId), eq(workspaceMembers.workspaceId, workspaceId)))
    .limit(1);
  const row = rows[0];
  if (!row) throw Errors.notFound("Member not found.");
  return { ...row, role: row.role as Role };
}

async function countOwners(workspaceId: string): Promise<number> {
  const rows = await getDb()
    .select({ value: count() })
    .from(workspaceMembers)
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.role, "owner")));
  return Number(rows[0]?.value ?? 0);
}

const patchSchema = z.object({ role: memberRoleSchema });

export const PATCH = route<Params>(async (req, { params }) => {
  const ctx = await requireWorkspace(req, params.workspaceId, "admin");
  const input = await readJson(req, patchSchema);
  const target = await loadMember(ctx.workspace.id, params.memberId);

  if ((target.role === "owner" || input.role === "owner") && ctx.role !== "owner") {
    throw Errors.forbidden("Only a workspace owner can change owner roles.");
  }
  if (target.role === "owner" && input.role !== "owner" && (await countOwners(ctx.workspace.id)) <= 1) {
    throw new AppError(403, "LAST_OWNER", "A workspace must keep at least one owner.");
  }

  if (target.role !== input.role) {
    await getDb()
      .update(workspaceMembers)
      .set({ role: input.role })
      .where(and(eq(workspaceMembers.id, target.id), eq(workspaceMembers.workspaceId, ctx.workspace.id)));
    await recordAudit({
      workspaceId: ctx.workspace.id,
      actorUserId: ctx.user.id,
      action: "member.role_changed",
      targetType: "member",
      targetId: target.id,
      metadata: { from: target.role, to: input.role },
    });
  }

  return json({ member: serializeMember({ ...target, role: input.role }) });
});

export const DELETE = route<Params>(async (req, { params }) => {
  const ctx = await requireWorkspace(req, params.workspaceId, "admin");
  const target = await loadMember(ctx.workspace.id, params.memberId);

  if (target.role === "owner" && ctx.role !== "owner") {
    throw Errors.forbidden("Only a workspace owner can remove an owner.");
  }
  if (target.role === "owner" && (await countOwners(ctx.workspace.id)) <= 1) {
    throw new AppError(403, "LAST_OWNER", "A workspace must keep at least one owner.");
  }

  await getDb()
    .delete(workspaceMembers)
    .where(and(eq(workspaceMembers.id, target.id), eq(workspaceMembers.workspaceId, ctx.workspace.id)));
  await recordAudit({
    workspaceId: ctx.workspace.id,
    actorUserId: ctx.user.id,
    action: "member.removed",
    targetType: "member",
    targetId: target.id,
  });
  return noContent();
});
