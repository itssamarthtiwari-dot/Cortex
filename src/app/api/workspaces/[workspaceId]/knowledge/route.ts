import { z } from "zod";
import { route } from "@/lib/api/handler";
import { readJson } from "@/lib/api/validation";
import { json } from "@/lib/api/response";
import { serializeKnowledgeSource } from "@/lib/api/serializers";
import { requireWorkspace } from "@/lib/auth/guards";
import { recordAudit } from "@/lib/audit";
import { enforceRateLimit } from "@/lib/security/rate-limit";
import {
  createTextSource,
  createUrlSource,
  listSourceRows,
} from "@/lib/knowledge/ingest";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { workspaceId: string };

export const GET = route<Params>(async (req, { params }) => {
  const ctx = await requireWorkspace(req, params.workspaceId, "member");
  const rows = await listSourceRows(ctx.workspace.id);
  return json({ sources: rows.map(serializeKnowledgeSource) });
});

const titleSchema = z
  .string()
  .trim()
  .min(1, "Title is required.")
  .max(120, "Title must be 120 characters or fewer.");

const createSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("text"),
    title: titleSchema,
    content: z
      .string()
      .trim()
      .min(1, "Content is required.")
      .max(100_000, "Content must be 100,000 characters or fewer."),
  }),
  z.object({
    type: z.literal("faq"),
    title: titleSchema,
    faqs: z
      .array(
        z.object({
          question: z
            .string()
            .trim()
            .min(1, "Question is required.")
            .max(300, "Questions must be 300 characters or fewer."),
          answer: z
            .string()
            .trim()
            .min(1, "Answer is required.")
            .max(5000, "Answers must be 5,000 characters or fewer."),
        }),
      )
      .min(1, "Add at least one FAQ.")
      .max(100, "Add at most 100 FAQs per source."),
  }),
  z.object({
    type: z.literal("url"),
    url: z.string().trim().min(1, "URL is required.").max(2000, "URL is too long."),
    title: titleSchema.optional(),
  }),
]);

/** Creates a text, FAQ or public URL knowledge source (processed synchronously). */
export const POST = route<Params>(async (req, { params }) => {
  const ctx = await requireWorkspace(req, params.workspaceId, "admin");
  enforceRateLimit(
    `knowledge-create:${ctx.user.id}`,
    30,
    60 * 1000,
    "You're adding knowledge too quickly. Please wait a moment.",
  );
  const input = await readJson(req, createSchema);

  let row;
  if (input.type === "text") {
    row = await createTextSource({
      workspaceId: ctx.workspace.id,
      userId: ctx.user.id,
      type: "text",
      title: input.title,
      rawText: input.content,
    });
  } else if (input.type === "faq") {
    const rawText = input.faqs
      .map((faq) => `Q: ${faq.question}\nA: ${faq.answer}`)
      .join("\n\n");
    row = await createTextSource({
      workspaceId: ctx.workspace.id,
      userId: ctx.user.id,
      type: "faq",
      title: input.title,
      rawText,
    });
  } else {
    row = await createUrlSource({
      workspaceId: ctx.workspace.id,
      userId: ctx.user.id,
      url: input.url,
      title: input.title,
    });
  }

  await recordAudit({
    workspaceId: ctx.workspace.id,
    actorUserId: ctx.user.id,
    action: "knowledge.created",
    targetType: "knowledge_source",
    targetId: row.id,
    metadata: { type: row.type, status: row.status },
  });

  return json({ source: serializeKnowledgeSource(row) }, { status: 201 });
});
