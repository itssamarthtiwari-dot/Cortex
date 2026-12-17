import { z } from "zod";
import { route } from "@/lib/api/handler";
import { readQuery } from "@/lib/api/validation";
import { json } from "@/lib/api/response";
import { serializeConversation } from "@/lib/api/serializers";
import { requireWorkspace } from "@/lib/auth/guards";
import { listConversations } from "@/lib/conversations/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { workspaceId: string };

const querySchema = z.object({
  status: z.enum(["open", "needs_human", "resolved"]).optional(),
  search: z.string().trim().min(1).max(100).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});

export const GET = route<Params>(async (req, { params }) => {
  const ctx = await requireWorkspace(req, params.workspaceId, "member");
  const query = readQuery(req, querySchema);
  const { rows, total } = await listConversations({
    workspaceId: ctx.workspace.id,
    status: query.status,
    search: query.search,
    limit: query.limit,
    offset: query.offset,
  });

  return json({
    conversations: rows.map((row) => serializeConversation(row.conversation, row.contact)),
    pagination: { limit: query.limit, offset: query.offset, total },
  });
});
