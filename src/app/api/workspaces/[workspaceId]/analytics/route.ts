import { z } from "zod";
import { route } from "@/lib/api/handler";
import { readQuery } from "@/lib/api/validation";
import { json } from "@/lib/api/response";
import { requireWorkspace } from "@/lib/auth/guards";
import { getWorkspaceAnalytics } from "@/lib/analytics/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { workspaceId: string };

const querySchema = z.object({
  days: z.coerce.number().int().min(1).max(90).default(7),
});

export const GET = route<Params>(async (req, { params }) => {
  const ctx = await requireWorkspace(req, params.workspaceId, "member");
  const { days } = readQuery(req, querySchema);
  return json(await getWorkspaceAnalytics(ctx.workspace.id, days));
});
