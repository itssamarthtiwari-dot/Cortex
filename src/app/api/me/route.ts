import { eq } from "drizzle-orm";
import { z } from "zod";
import { route } from "@/lib/api/handler";
import { readJson } from "@/lib/api/validation";
import { json } from "@/lib/api/response";
import { AppError, Errors } from "@/lib/api/errors";
import { serializeUser } from "@/lib/api/serializers";
import { buildSessionPayload } from "@/lib/auth/payload";
import { hashPassword, verifyPassword } from "@/lib/auth/password";
import { requireUser } from "@/lib/auth/guards";
import { getDb } from "@/lib/db/client";
import { users } from "@/lib/db/schema";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req) => {
  const { user } = await requireUser(req);
  return json(await buildSessionPayload(user));
});

const patchSchema = z
  .object({
    name: z.string().trim().min(1, "Name is required.").max(80, "Name must be 80 characters or fewer.").optional(),
    currentPassword: z.string().min(1, "Current password is required.").max(128).optional(),
    newPassword: z
      .string()
      .min(8, "New password must be at least 8 characters.")
      .max(128, "New password must be 128 characters or fewer.")
      .optional(),
  })
  .refine((value) => Object.keys(value).length > 0, {
    message: "Provide at least one field to update.",
  })
  .refine((value) => Boolean(value.currentPassword) === Boolean(value.newPassword), {
    message: "currentPassword and newPassword must be provided together.",
    path: ["currentPassword"],
  });

export const PATCH = route(async (req) => {
  const { user } = await requireUser(req);
  const input = await readJson(req, patchSchema);
  const db = getDb();
  const updates: Partial<typeof users.$inferInsert> = { updatedAt: new Date() };

  if (input.name !== undefined) {
    updates.name = input.name;
  }
  if (input.newPassword !== undefined && input.currentPassword !== undefined) {
    const valid = await verifyPassword(input.currentPassword, user.passwordHash);
    if (!valid) {
      throw new AppError(401, "INVALID_CREDENTIALS", "Current password is incorrect.");
    }
    updates.passwordHash = await hashPassword(input.newPassword);
  }

  await db.update(users).set(updates).where(eq(users.id, user.id));
  const [updated] = await db.select().from(users).where(eq(users.id, user.id)).limit(1);
  if (!updated) throw Errors.notFound("Account not found.");
  return json({ user: serializeUser(updated) });
});
