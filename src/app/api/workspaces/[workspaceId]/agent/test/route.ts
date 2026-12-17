import { z } from "zod";
import { route } from "@/lib/api/handler";
import { readJson } from "@/lib/api/validation";
import { json } from "@/lib/api/response";
import { requireWorkspace } from "@/lib/auth/guards";
import { enforceRateLimit } from "@/lib/security/rate-limit";
import { previewAgentReply } from "@/lib/agent/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { workspaceId: string };

const schema = z.object({
  message: z
    .string()
    .trim()
    .min(1, "Enter a message to test.")
    .max(2000, "Test messages must be 2000 characters or fewer."),
});

/**
 * Generates a real AI reply using saved config + knowledge. Does not send
 * anything over WhatsApp and does not create a conversation message.
 */
export const POST = route<Params>(async (req, { params }) => {
  const ctx = await requireWorkspace(req, params.workspaceId, "admin");
  enforceRateLimit(
    `agent-test:${ctx.user.id}`,
    20,
    60 * 1000,
    "You're testing the agent too quickly. Wait a moment and try again.",
  );
  const input = await readJson(req, schema);
  const result = await previewAgentReply({
    workspaceId: ctx.workspace.id,
    message: input.message,
  });
  return json(result);
});
