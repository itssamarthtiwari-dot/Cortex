import type { User } from "@/lib/db/schema";
import { serializeUser, serializeWorkspace } from "@/lib/api/serializers";
import { listUserWorkspaces } from "@/lib/workspaces/service";

/** Shared `{ user, workspaces }` payload for auth and /api/me responses. */
export async function buildSessionPayload(user: User) {
  const memberships = await listUserWorkspaces(user.id);
  return {
    user: serializeUser(user),
    workspaces: memberships.map((membership) =>
      serializeWorkspace(membership.workspace, membership.role),
    ),
  };
}
