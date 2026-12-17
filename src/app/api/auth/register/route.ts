import { eq } from "drizzle-orm";
import { z } from "zod";
import { route } from "@/lib/api/handler";
import { readJson } from "@/lib/api/validation";
import { json } from "@/lib/api/response";
import { Errors } from "@/lib/api/errors";
import { emailSchema } from "@/lib/api/schemas";
import { serializeUser, serializeWorkspace } from "@/lib/api/serializers";
import { getDb } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { hashPassword } from "@/lib/auth/password";
import { buildSessionCookie, createSession } from "@/lib/auth/session";
import { clientIp, enforceRateLimit } from "@/lib/security/rate-limit";
import { createWorkspaceForUser } from "@/lib/workspaces/service";
import { recordAudit } from "@/lib/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const schema = z.object({
  name: z.string().trim().min(1, "Name is required.").max(80, "Name must be 80 characters or fewer."),
  email: emailSchema,
  password: z
    .string()
    .min(8, "Password must be at least 8 characters.")
    .max(128, "Password must be 128 characters or fewer."),
  workspaceName: z
    .string()
    .trim()
    .min(1, "Workspace name cannot be empty.")
    .max(80, "Workspace name must be 80 characters or fewer.")
    .optional(),
});

export const POST = route(async (req) => {
  enforceRateLimit(
    `register:${clientIp(req)}`,
    10,
    10 * 60 * 1000,
    "Too many sign-up attempts. Please try again later.",
  );
  const input = await readJson(req, schema);
  const db = getDb();

  const existing = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, input.email))
    .limit(1);
  if (existing[0]) {
    throw Errors.conflict("EMAIL_TAKEN", "An account with this email already exists.");
  }

  const userId = newId("usr");
  const now = new Date();
  const passwordHash = await hashPassword(input.password);
  try {
    await db.insert(users).values({
      id: userId,
      email: input.email,
      name: input.name,
      passwordHash,
      createdAt: now,
      updatedAt: now,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (/UNIQUE|constraint/i.test(message)) {
      throw Errors.conflict("EMAIL_TAKEN", "An account with this email already exists.");
    }
    throw error;
  }

  const workspaceName = input.workspaceName?.trim() || `${input.name}'s workspace`;
  const { workspace } = await createWorkspaceForUser({ userId, name: workspaceName });

  const session = await createSession(userId);
  const [userRow] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  await recordAudit({
    workspaceId: workspace.id,
    actorUserId: userId,
    action: "workspace.created",
    targetType: "workspace",
    targetId: workspace.id,
  });

  return json(
    {
      user: serializeUser(userRow),
      workspaces: [serializeWorkspace(workspace, "owner")],
    },
    {
      status: 201,
      headers: { "Set-Cookie": buildSessionCookie(session.token, session.expiresAt) },
    },
  );
});
