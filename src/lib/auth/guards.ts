import { and, eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { workspaceMembers, workspaces, type User, type Workspace } from "@/lib/db/schema";
import { getAppUrl } from "@/lib/config";
import { AppError, Errors } from "@/lib/api/errors";
import { getAuthFromRequest, type AuthContext } from "./session";

export type Role = "owner" | "admin" | "member";

const ROLE_RANK: Record<Role, number> = { member: 1, admin: 2, owner: 3 };

export function hasRole(role: Role, minimum: Role): boolean {
  return ROLE_RANK[role] >= ROLE_RANK[minimum];
}

export function isRole(value: string): value is Role {
  return value === "owner" || value === "admin" || value === "member";
}

/**
 * CSRF defence for cookie-authenticated mutations: when a browser sends an
 * Origin header it must match the host serving the API (or APP_URL). Requests
 * without an Origin header (server-to-server, tests, curl) are allowed; the
 * session cookie is SameSite=Lax so cross-site browser POSTs do not carry it.
 */
export function assertSameOriginForMutation(req: Request): void {
  const method = req.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return;

  const origin = req.headers.get("origin");
  if (!origin) return;

  let originHost: string;
  try {
    originHost = new URL(origin).host.toLowerCase();
  } catch {
    throw new AppError(403, "CSRF_ORIGIN_MISMATCH", "Request origin is not allowed.");
  }

  const allowedHosts = new Set<string>();
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  if (host) allowedHosts.add(host.split(",")[0].trim().toLowerCase());
  try {
    allowedHosts.add(new URL(getAppUrl()).host.toLowerCase());
  } catch {
    // Ignore malformed APP_URL; Host header still applies.
  }

  if (!allowedHosts.has(originHost)) {
    throw new AppError(403, "CSRF_ORIGIN_MISMATCH", "Request origin is not allowed.");
  }
}

/** Requires a valid session; also enforces same-origin on mutations. */
export async function requireUser(req: Request): Promise<AuthContext> {
  const auth = await getAuthFromRequest(req);
  if (!auth) {
    throw Errors.unauthenticated();
  }
  assertSameOriginForMutation(req);
  return auth;
}

export type WorkspaceAccess = {
  workspace: Workspace;
  role: Role;
  memberId: string;
};

export async function getWorkspaceAccess(userId: string, workspaceId: string): Promise<WorkspaceAccess | null> {
  const rows = await getDb()
    .select({ workspace: workspaces, member: workspaceMembers })
    .from(workspaceMembers)
    .innerJoin(workspaces, eq(workspaceMembers.workspaceId, workspaces.id))
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.userId, userId)))
    .limit(1);

  const row = rows[0];
  if (!row) return null;
  const role: Role = isRole(row.member.role) ? row.member.role : "member";
  return { workspace: row.workspace, role, memberId: row.member.id };
}

export type WorkspaceContext = AuthContext &
  WorkspaceAccess & {
    user: User;
  };

/**
 * Resolves the caller's session and membership for a workspace route.
 * Unknown workspaces and workspaces the caller does not belong to both return
 * 404 so workspace ids cannot be probed.
 */
export async function requireWorkspace(
  req: Request,
  workspaceId: string,
  minimumRole: Role = "member",
): Promise<WorkspaceContext> {
  const auth = await requireUser(req);
  const access = await getWorkspaceAccess(auth.user.id, workspaceId);
  if (!access) {
    throw Errors.notFound("Workspace not found.");
  }
  if (!hasRole(access.role, minimumRole)) {
    throw Errors.forbidden("Your role in this workspace does not allow this action.");
  }
  return { ...auth, ...access };
}
