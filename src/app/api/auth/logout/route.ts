import { route } from "@/lib/api/handler";
import { noContent } from "@/lib/api/response";
import {
  buildClearSessionCookie,
  destroySessionByToken,
  getSessionToken,
} from "@/lib/auth/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = route(async (req) => {
  const token = getSessionToken(req);
  if (token) {
    await destroySessionByToken(token);
  }
  return noContent({ "Set-Cookie": buildClearSessionCookie() });
});
