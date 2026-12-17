import { route } from "@/lib/api/handler";
import { json } from "@/lib/api/response";
import { buildSessionPayload } from "@/lib/auth/payload";
import { getAuthFromRequest } from "@/lib/auth/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Never 401: lets the frontend check auth state without console errors. */
export const GET = route(async (req) => {
  const auth = await getAuthFromRequest(req);
  if (!auth) {
    return json({ authenticated: false, user: null, workspaces: [] });
  }
  const payload = await buildSessionPayload(auth.user);
  return json({ authenticated: true, ...payload });
});
