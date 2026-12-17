import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import { route } from "@/lib/api/handler";
import { readJson } from "@/lib/api/validation";
import { json } from "@/lib/api/response";
import { AppError, Errors } from "@/lib/api/errors";
import { emailSchema, memberRoleSchema } from "@/lib/api/schemas";
import { serializeMember } from "@/lib/api/serializers";
import { requireWorkspace } from "@/lib/auth/guards";
import { recordAudit } from "@/lib/audit";
import { getDb } from "@/lib/db/client";
import { users, workspaceMembers } from "@/lib/db/schema";
import { newId } from "@/lib/ids";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { workspaceId: string };

export const GET = route<Params>(async (req, { params }) => {
  const ctx = await requireWorkspace(req, params.workspaceId, "member");
  const rows = await getDb()
    .select({
      id: workspaceMembers.id,
      userId: workspaceMembers.userId,
      name: users.name,
      email: users.email,
      role: workspaceMembers.role,
      createdAt: workspaceMembers.createdAt,
    })
    .from(workspaceMembers)
    .innerJoin(users, eq(workspaceMembers.userId, users.id))
    .where(eq(workspaceMembers.workspaceId, ctx.workspace.id))
    .orderBy(asc(workspaceMembers.createdAt));
  return json({ members: rows.map(serializeMember) });
});

const addSchema = z.object({
  email: emailSchema,
  role: memberRoleSchema.default("member"),
});

export const POST = route<Params>(async (req, { params }) => {
  const ctx = await requireWorkspace(req, params.workspaceId, "admin");
  const input = await readJson(req, addSchema);

  if (input.role === "owner" && ctx.role !== "owner") {
    throw Errors.forbidden("Only a workspace owner can grant the owner role.");
  }

  const db = getDb();
  const [invitee] = await db.select().from(users).where(eq(users.email, input.email)).limit(1);
  if (!invitee) {
    throw new AppError(
      404,
      "USER_NOT_FOUND",
      "No Cortex account uses that email yet. Ask them to sign up first.",
    );
  }

  const existing = await db
    .select({ id: workspaceMembers.id })
    .from(workspaceMembers)
    .where(
      and(
        eq(workspaceMembers.workspaceId, ctx.workspace.id),
        eq(workspaceMembers.userId, invitee.id),
      ),
    )
    .limit(1);
  if (existing[0]) {
    throw Errors.conflict("ALREADY_MEMBER", "That person is already a member of this workspace.");
  }

  const now = new Date();
  const memberId = newId("wsm");
  await db.insert(workspaceMembers).values({
    id: memberId,
    workspaceId: ctx.workspace.id,
    userId: invitee.id,
    role: input.role,
    createdAt: now,
  });
  await recordAudit({
    workspaceId: ctx.workspace.id,
    actorUserId: ctx.user.id,
    action: "member.added",
    targetType: "member",
    targetId: memberId,
    metadata: { role: input.role },
  });

  return json(
    {
      member: serializeMember({
        id: memberId,
        userId: invitee.id,
        name: invitee.name,
        email: invitee.email,
        role: input.role,
        createdAt: now,
      }),
    },
    { status: 201 },
  );
});
