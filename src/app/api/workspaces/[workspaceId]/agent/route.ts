import { z } from "zod";
import { route } from "@/lib/api/handler";
import { readJson } from "@/lib/api/validation";
import { json } from "@/lib/api/response";
import { requireWorkspace } from "@/lib/auth/guards";
import { AGENT_TONES, MAX_HANDOFF_KEYWORDS, MAX_KEYWORD_LENGTH } from "@/lib/agent/defaults";
import { getAgentConfig, updateAgentConfig } from "@/lib/agent/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { workspaceId: string };

export const GET = route<Params>(async (req, { params }) => {
  const ctx = await requireWorkspace(req, params.workspaceId, "member");
  return json({ agent: await getAgentConfig(ctx.workspace.id) });
});

const patchSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1, "Agent name is required.")
      .max(60, "Agent name must be 60 characters or fewer.")
      .optional(),
    tone: z.enum(AGENT_TONES).optional(),
    instructions: z
      .string()
      .trim()
      .min(10, "Instructions must be at least 10 characters.")
      .max(4000, "Instructions must be 4000 characters or fewer.")
      .optional(),
    enabled: z.boolean().optional(),
    handoffEnabled: z.boolean().optional(),
    handoffKeywords: z
      .array(
        z
          .string()
          .trim()
          .min(1, "Keywords cannot be empty.")
          .max(MAX_KEYWORD_LENGTH, `Keywords must be ${MAX_KEYWORD_LENGTH} characters or fewer.`),
      )
      .max(MAX_HANDOFF_KEYWORDS, `You can add up to ${MAX_HANDOFF_KEYWORDS} keywords.`)
      .optional(),
  })
  .refine((value) => Object.values(value).some((field) => field !== undefined), {
    message: "Provide at least one field to update.",
  });

export const PATCH = route<Params>(async (req, { params }) => {
  const ctx = await requireWorkspace(req, params.workspaceId, "admin");
  const input = await readJson(req, patchSchema);
  const agent = await updateAgentConfig({
    workspaceId: ctx.workspace.id,
    userId: ctx.user.id,
    changes: input,
  });
  return json({ agent });
});
