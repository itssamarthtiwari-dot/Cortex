import { z } from "zod";
import { route } from "@/lib/api/handler";
import { readJson } from "@/lib/api/validation";
import { json } from "@/lib/api/response";
import { requireWorkspace } from "@/lib/auth/guards";
import { retrieveChunks } from "@/lib/knowledge/retrieval";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { workspaceId: string };

const schema = z.object({
  query: z
    .string()
    .trim()
    .min(1, "Enter a search query.")
    .max(500, "Query must be 500 characters or fewer."),
  limit: z.number().int().min(1).max(20).default(5),
});

/** Retrieval preview: shows the chunks the agent would ground an answer on. */
export const POST = route<Params>(async (req, { params }) => {
  const ctx = await requireWorkspace(req, params.workspaceId, "member");
  const input = await readJson(req, schema);
  const results = await retrieveChunks(ctx.workspace.id, input.query, input.limit);
  return json({ results });
});
