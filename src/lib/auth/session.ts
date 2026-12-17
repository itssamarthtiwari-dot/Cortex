import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { sessions, users, type User } from "@/lib/db/schema";
import { getSessionTtlDays, isCookieSecure } from "@/lib/config";
import { generateToken, sha256Hex } from "@/lib/security/crypto";

export const SESSION_COOKIE_NAME = "cortex_session";

export type AuthContext = {
  user: User;
  sessionId: string;
};

export function hashSessionToken(token: string): string {
  return sha256Hex(token);
}

export function parseCookieHeader(header: string | null): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!header) return cookies;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    const name = part.slice(0, index).trim();
    const rawValue = part.slice(index + 1).trim();
    if (!name) continue;
    try {
      cookies[name] = decodeURIComponent(rawValue);
    } catch {
      cookies[name] = rawValue;
    }
  }
  return cookies;
}

export function getSessionToken(req: Request): string | null {
  const token = parseCookieHeader(req.headers.get("cookie"))[SESSION_COOKIE_NAME];
  return token && token.length >= 20 ? token : null;
}

/**
 * Creates a session row. The raw token is returned once for the cookie; only
 * its SHA-256 hash is stored, so a database leak cannot be replayed.
 */
export async function createSession(
  userId: string,
): Promise<{ token: string; sessionId: string; expiresAt: Date }> {
  const token = generateToken(32);
  const sessionId = hashSessionToken(token);
  const expiresAt = new Date(Date.now() + getSessionTtlDays() * 24 * 60 * 60 * 1000);
  await getDb().insert(sessions).values({ id: sessionId, userId, expiresAt });
  return { token, sessionId, expiresAt };
}

export async function getAuthFromRequest(req: Request): Promise<AuthContext | null> {
  const token = getSessionToken(req);
  if (!token) return null;
  const sessionId = hashSessionToken(token);
  const rows = await getDb()
    .select({ session: sessions, user: users })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(eq(sessions.id, sessionId))
    .limit(1);

  const row = rows[0];
  if (!row) return null;

  if (row.session.expiresAt.getTime() <= Date.now()) {
    await getDb().delete(sessions).where(eq(sessions.id, sessionId));
    return null;
  }
  return { user: row.user, sessionId };
}

export async function destroySessionByToken(token: string): Promise<void> {
  const sessionId = hashSessionToken(token);
  await getDb().delete(sessions).where(eq(sessions.id, sessionId));
}

export function buildSessionCookie(token: string, expiresAt: Date): string {
  const maxAge = Math.max(0, Math.floor((expiresAt.getTime() - Date.now()) / 1000));
  const parts = [
    `${SESSION_COOKIE_NAME}=${token}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAge}`,
    `Expires=${expiresAt.toUTCString()}`,
  ];
  if (isCookieSecure()) parts.push("Secure");
  return parts.join("; ");
}

export function buildClearSessionCookie(): string {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
    "Expires=Thu, 01 Jan 1970 00:00:00 GMT",
  ];
  if (isCookieSecure()) parts.push("Secure");
  return parts.join("; ");
}

/** Extracts the `cortex_session` value from a response's Set-Cookie header. */
export function extractSessionTokenFromSetCookie(setCookie: string | null | undefined): string | null {
  if (!setCookie) return null;
  const match = setCookie.match(new RegExp(`^${SESSION_COOKIE_NAME}=([^;]+)`));
  return match ? match[1] : null;
}

export function cookieHeaderFromToken(token: string): string {
  return `${SESSION_COOKIE_NAME}=${token}`;
}
