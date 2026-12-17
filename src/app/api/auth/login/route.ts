import { eq } from "drizzle-orm";
import { z } from "zod";
import { route } from "@/lib/api/handler";
import { readJson } from "@/lib/api/validation";
import { json } from "@/lib/api/response";
import { AppError } from "@/lib/api/errors";
import { emailSchema } from "@/lib/api/schemas";
import { buildSessionPayload } from "@/lib/auth/payload";
import { getDummyPasswordHash, verifyPassword } from "@/lib/auth/password";
import { buildSessionCookie, createSession } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { clientIp, enforceRateLimit } from "@/lib/security/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const schema = z.object({
  email: emailSchema,
  password: z.string().min(1, "Password is required.").max(128, "Password is too long."),
});

export const POST = route(async (req) => {
  enforceRateLimit(
    `login-ip:${clientIp(req)}`,
    30,
    10 * 60 * 1000,
    "Too many sign-in attempts. Please try again later.",
  );
  const input = await readJson(req, schema);
  enforceRateLimit(
    `login-email:${input.email}`,
    10,
    10 * 60 * 1000,
    "Too many sign-in attempts for this account. Please try again later.",
  );

  const [user] = await getDb().select().from(users).where(eq(users.email, input.email)).limit(1);

  // Always run a scrypt verification so response timing does not reveal
  // whether the email exists.
  const storedHash = user?.passwordHash ?? (await getDummyPasswordHash());
  const valid = await verifyPassword(input.password, storedHash);
  if (!user || !valid) {
    throw new AppError(401, "INVALID_CREDENTIALS", "Invalid email or password.");
  }

  const session = await createSession(user.id);
  const payload = await buildSessionPayload(user);

  return json(
    payload,
    {
      headers: { "Set-Cookie": buildSessionCookie(session.token, session.expiresAt) },
    },
  );
});
