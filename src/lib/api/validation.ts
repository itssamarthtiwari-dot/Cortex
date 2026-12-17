import type { ZodType } from "zod";
import { AppError, Errors, zodIssues } from "./errors";

export const MAX_JSON_BYTES = 1024 * 1024; // 1 MiB

/**
 * Reads and validates a JSON request body. Enforces content type and size so
 * malformed or oversized payloads fail with clear 4xx errors.
 */
export async function readJson<T>(
  req: Request,
  schema: ZodType<T>,
  opts: { maxBytes?: number } = {},
): Promise<T> {
  const maxBytes = opts.maxBytes ?? MAX_JSON_BYTES;
  const contentType = (req.headers.get("content-type") ?? "").toLowerCase();
  if (!contentType.includes("application/json")) {
    throw Errors.unsupportedMediaType("Content-Type must be application/json.");
  }

  const declaredLength = Number.parseInt(req.headers.get("content-length") ?? "", 10);
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw Errors.payloadTooLarge();
  }

  const text = await req.text();
  if (Buffer.byteLength(text, "utf8") > maxBytes) {
    throw Errors.payloadTooLarge();
  }
  if (!text.trim()) {
    throw Errors.invalidJson("Request body is required.");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw Errors.invalidJson();
  }

  const result = schema.safeParse(parsed);
  if (!result.success) {
    throw new AppError(400, "VALIDATION_ERROR", "Request validation failed.", zodIssues(result.error));
  }
  return result.data;
}

/**
 * Validates query string parameters. Empty values (`?status=`) are treated as
 * absent so frontends can bind form fields directly.
 */
export function readQuery<T>(req: Request, schema: ZodType<T>): T {
  const url = new URL(req.url);
  const raw: Record<string, string> = {};
  for (const [key, value] of url.searchParams.entries()) {
    if (value === "") continue;
    if (!(key in raw)) raw[key] = value;
  }
  const result = schema.safeParse(raw);
  if (!result.success) {
    throw new AppError(400, "VALIDATION_ERROR", "Query parameters are invalid.", zodIssues(result.error));
  }
  return result.data;
}

/** Parses raw JSON without a schema (used for provider payloads). */
export function parseJsonText(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw Errors.invalidJson();
  }
}
