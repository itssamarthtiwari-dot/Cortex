import { route } from "@/lib/api/handler";
import { json } from "@/lib/api/response";
import { Errors } from "@/lib/api/errors";
import { serializeKnowledgeSource } from "@/lib/api/serializers";
import { requireWorkspace } from "@/lib/auth/guards";
import { recordAudit } from "@/lib/audit";
import { enforceRateLimit } from "@/lib/security/rate-limit";
import {
  MAX_UPLOAD_BYTES,
  extractTextFromFile,
  isSupportedUpload,
} from "@/lib/knowledge/extract";
import { createFileSource } from "@/lib/knowledge/ingest";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { workspaceId: string };

const FORM_OVERHEAD_BYTES = 64 * 1024;

type UploadedFileLike = {
  name: string;
  size: number;
  type?: string;
  arrayBuffer: () => Promise<ArrayBuffer>;
};

function isUploadedFile(value: unknown): value is UploadedFileLike {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<UploadedFileLike>;
  return (
    typeof candidate.name === "string" &&
    typeof candidate.size === "number" &&
    typeof candidate.arrayBuffer === "function"
  );
}

/** Multipart upload: `file` (required) and optional `title`. */
export const POST = route<Params>(async (req, { params }) => {
  const ctx = await requireWorkspace(req, params.workspaceId, "admin");
  enforceRateLimit(
    `knowledge-upload:${ctx.user.id}`,
    20,
    60 * 1000,
    "You're uploading files too quickly. Please wait a moment.",
  );

  const contentType = (req.headers.get("content-type") ?? "").toLowerCase();
  if (!contentType.includes("multipart/form-data")) {
    throw Errors.unsupportedMediaType("Upload must use multipart/form-data.");
  }
  const declaredLength = Number.parseInt(req.headers.get("content-length") ?? "", 10);
  if (Number.isFinite(declaredLength) && declaredLength > MAX_UPLOAD_BYTES + FORM_OVERHEAD_BYTES) {
    throw Errors.payloadTooLarge("Files must be 5 MB or smaller.");
  }

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    throw Errors.validation("Upload must be multipart/form-data with a file field.");
  }

  const file = form.get("file");
  if (!isUploadedFile(file)) {
    throw Errors.validation("Attach a file in the `file` field.", [
      { path: "file", message: "File is required." },
    ]);
  }
  if (file.size === 0) {
    throw Errors.validation("The uploaded file is empty.", [
      { path: "file", message: "File is empty." },
    ]);
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    throw Errors.payloadTooLarge("Files must be 5 MB or smaller.");
  }

  const filename = file.name.replace(/[\\/]/g, "_").slice(0, 255);
  if (!isSupportedUpload(filename)) {
    throw Errors.unsupportedMediaType(
      "Unsupported file type. Upload TXT, MD, CSV, JSON, PDF or DOCX.",
    );
  }

  const buffer = Buffer.from(await file.arrayBuffer());
  if (buffer.length > MAX_UPLOAD_BYTES) {
    throw Errors.payloadTooLarge("Files must be 5 MB or smaller.");
  }

  const rawTitle = form.get("title");
  const title = typeof rawTitle === "string" ? rawTitle.trim().slice(0, 120) : undefined;

  const rawText = await extractTextFromFile({ filename, buffer });
  const row = await createFileSource({
    workspaceId: ctx.workspace.id,
    userId: ctx.user.id,
    filename,
    mimeType: file.type || null,
    title: title || undefined,
    rawText,
  });

  await recordAudit({
    workspaceId: ctx.workspace.id,
    actorUserId: ctx.user.id,
    action: "knowledge.created",
    targetType: "knowledge_source",
    targetId: row.id,
    metadata: { type: "file", status: row.status },
  });

  return json({ source: serializeKnowledgeSource(row) }, { status: 201 });
});
