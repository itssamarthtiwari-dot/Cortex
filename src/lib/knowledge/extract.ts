import path from "node:path";
import { Errors } from "@/lib/api/errors";

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // 5 MiB
export const MAX_EXTRACTED_CHARS = 300_000;

const TEXT_EXTENSIONS = new Set([".txt", ".md", ".markdown", ".csv", ".json", ".tsv", ".log"]);

export function fileExtension(filename: string): string {
  return path.extname(filename).toLowerCase();
}

export function isSupportedUpload(filename: string): boolean {
  const ext = fileExtension(filename);
  return TEXT_EXTENSIONS.has(ext) || ext === ".pdf" || ext === ".docx";
}

export function normalizeExtractedText(text: string): string {
  return text
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .replace(/\u0000/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Extracts plain text from an uploaded document. Supported: TXT, MD, CSV,
 * JSON, TSV, LOG, PDF (text-based), DOCX. Failures produce clear 415/422
 * errors and never store an empty source.
 */
export async function extractTextFromFile(input: { filename: string; buffer: Buffer }): Promise<string> {
  const ext = fileExtension(input.filename);
  let text: string;

  if (TEXT_EXTENSIONS.has(ext)) {
    text = input.buffer.toString("utf8");
  } else if (ext === ".pdf") {
    try {
      const { extractText } = await import("unpdf");
      const result = await extractText(new Uint8Array(input.buffer), { mergePages: true });
      text = Array.isArray(result.text) ? result.text.join("\n\n") : result.text;
    } catch (error) {
      console.error("[cortex] PDF extraction failed:", error instanceof Error ? error.message : error);
      throw Errors.unprocessable(
        "FILE_EXTRACTION_FAILED",
        "Could not read text from this PDF. It may be scanned, encrypted or corrupted.",
      );
    }
  } else if (ext === ".docx") {
    try {
      const mammoth = await import("mammoth");
      const result = await mammoth.extractRawText({ buffer: input.buffer });
      text = result.value;
    } catch (error) {
      console.error("[cortex] DOCX extraction failed:", error instanceof Error ? error.message : error);
      throw Errors.unprocessable("FILE_EXTRACTION_FAILED", "Could not read text from this DOCX file.");
    }
  } else {
    throw Errors.unsupportedMediaType(
      "Unsupported file type. Upload TXT, MD, CSV, JSON, PDF or DOCX.",
    );
  }

  const normalized = normalizeExtractedText(text);
  if (!normalized) {
    throw Errors.unprocessable("FILE_EXTRACTION_FAILED", "No readable text was found in this file.");
  }
  if (normalized.length > MAX_EXTRACTED_CHARS) {
    throw Errors.payloadTooLarge("Extracted text is too large (limit 300,000 characters).");
  }
  return normalized;
}
