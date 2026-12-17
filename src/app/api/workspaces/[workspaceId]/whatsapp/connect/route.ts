import { z } from "zod";
import { route } from "@/lib/api/handler";
import { readJson } from "@/lib/api/validation";
import { json } from "@/lib/api/response";
import { requireWorkspace } from "@/lib/auth/guards";
import { connectWorkspaceWhatsApp } from "@/lib/whatsapp/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { workspaceId: string };

const metaIdSchema = z
  .string()
  .trim()
  .regex(/^\d{1,40}$/, "Must be a numeric Meta id.");

const schema = z.object({
  code: z.string().trim().min(1, "Signup code is required.").max(4000, "Signup code is too long."),
  wabaId: metaIdSchema,
  phoneNumberId: metaIdSchema,
});

/**
 * Completes Embedded Signup. The frontend posts the one-time code plus the
 * WABA and phone number ids reported by Meta; the server performs the
 * exchange and stores the encrypted token only after verifying access.
 */
export const POST = route<Params>(async (req, { params }) => {
  const ctx = await requireWorkspace(req, params.workspaceId, "admin");
  const input = await readJson(req, schema);
  const state = await connectWorkspaceWhatsApp({
    workspaceId: ctx.workspace.id,
    userId: ctx.user.id,
    code: input.code,
    wabaId: input.wabaId,
    phoneNumberId: input.phoneNumberId,
  });
  return json(state);
});
