import { and, desc, eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import {
  knowledgeChunks,
  knowledgeSources,
  type KnowledgeSourceRow,
} from "@/lib/db/schema";
import { Errors } from "@/lib/api/errors";
import { newId } from "@/lib/ids";
import { extractReadableText } from "@/lib/security/html";
import { assertPublicHttpUrl, type LookupFn } from "@/lib/security/ssrf";
import { chunkText } from "./chunk";
import { MAX_EXTRACTED_CHARS } from "./extract";

export const MAX_URL_BYTES = 2 * 1024 * 1024; // 2 MiB
const MAX_REDIRECTS = 3;
const FETCH_TIMEOUT_MS = 10_000;
const CHUNK_INSERT_BATCH = 40;

export type FetchDeps = {
  lookup?: LookupFn;
  fetchImpl?: typeof fetch;
};

export type UrlDocument = {
  title: string;
  text: string;
  finalUrl: string;
};

function isRedirect(status: number): boolean {
  return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

/**
 * Fetches a public web page with SSRF protection on every hop, manual redirect
 * handling (max 3, each re-validated), a 10 s timeout and a 2 MiB size cap.
 */
export async function fetchUrlDocument(rawUrl: string, deps: FetchDeps = {}): Promise<UrlDocument> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  let current = await assertPublicHttpUrl(rawUrl, { lookup: deps.lookup });
  let response: Response | null = null;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    let res: Response;
    try {
      res = await fetchImpl(current.href, {
        method: "GET",
        redirect: "manual",
        headers: {
          "User-Agent": "CortexKnowledgeBot/1.0",
          Accept: "text/html,application/xhtml+xml,text/plain;q=0.9",
        },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
    } catch {
      throw Errors.unprocessable(
        "KNOWLEDGE_FETCH_FAILED",
        "The page could not be fetched. Check the URL and try again.",
      );
    }

    if (isRedirect(res.status)) {
      const location = res.headers.get("location");
      if (!location) {
        throw Errors.unprocessable("KNOWLEDGE_FETCH_FAILED", "The page returned an invalid redirect.");
      }
      if (hop === MAX_REDIRECTS) {
        throw Errors.unprocessable("KNOWLEDGE_FETCH_FAILED", "The page redirected too many times.");
      }
      let next: URL;
      try {
        next = new URL(location, current);
      } catch {
        throw Errors.unprocessable("KNOWLEDGE_FETCH_FAILED", "The page returned an invalid redirect.");
      }
      // Re-validate every redirect target so a public page cannot bounce us
      // to an internal address.
      current = await assertPublicHttpUrl(next.href, { lookup: deps.lookup });
      continue;
    }

    response = res;
    break;
  }

  if (!response) {
    throw Errors.unprocessable("KNOWLEDGE_FETCH_FAILED", "The page redirected too many times.");
  }
  if (!response.ok) {
    throw Errors.unprocessable("KNOWLEDGE_FETCH_FAILED", `The page returned HTTP ${response.status}.`);
  }

  const contentType = (response.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  const isHtml = contentType === "text/html" || contentType === "application/xhtml+xml";
  const isPlainText = contentType === "text/plain";
  if (!isHtml && !isPlainText) {
    throw Errors.unprocessable(
      "KNOWLEDGE_UNSUPPORTED_CONTENT",
      "Only HTML or plain-text web pages can be imported.",
    );
  }

  const declaredLength = Number.parseInt(response.headers.get("content-length") ?? "", 10);
  if (Number.isFinite(declaredLength) && declaredLength > MAX_URL_BYTES) {
    throw Errors.payloadTooLarge("The page is too large to import (limit 2 MB).");
  }

  let rawText: string;
  try {
    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length > MAX_URL_BYTES) {
      throw Errors.payloadTooLarge("The page is too large to import (limit 2 MB).");
    }
    rawText = buffer.toString("utf8");
  } catch (error) {
    if (error instanceof Error && error.name === "AppError") throw error;
    throw Errors.unprocessable("KNOWLEDGE_FETCH_FAILED", "The page could not be read completely.");
  }

  let pageTitle = "";
  let text: string;
  if (isHtml) {
    const extracted = extractReadableText(rawText);
    pageTitle = extracted.title;
    text = extracted.text;
  } else {
    text = rawText.replace(/\r\n?/g, "\n").trim();
  }

  if (text.length < 20) {
    throw Errors.unprocessable(
      "KNOWLEDGE_UNSUPPORTED_CONTENT",
      "No readable text was found on that page.",
    );
  }
  if (text.length > MAX_EXTRACTED_CHARS) {
    throw Errors.payloadTooLarge("The page text is too large to import (limit 300,000 characters).");
  }

  const fallbackTitle = new URL(current.href).hostname;
  return {
    title: (pageTitle || fallbackTitle).slice(0, 120),
    text,
    finalUrl: current.href,
  };
}

export async function getSourceRow(workspaceId: string, sourceId: string): Promise<KnowledgeSourceRow> {
  const rows = await getDb()
    .select()
    .from(knowledgeSources)
    .where(and(eq(knowledgeSources.id, sourceId), eq(knowledgeSources.workspaceId, workspaceId)))
    .limit(1);
  if (!rows[0]) {
    throw Errors.notFound("Knowledge source not found.");
  }
  return rows[0];
}

export async function listSourceRows(workspaceId: string): Promise<KnowledgeSourceRow[]> {
  return getDb()
    .select()
    .from(knowledgeSources)
    .where(eq(knowledgeSources.workspaceId, workspaceId))
    .orderBy(desc(knowledgeSources.createdAt));
}

/**
 * Chunks the stored raw text and replaces the source's chunks. Status moves
 * pending → processing → ready | failed. Indexing errors are recorded on the
 * source row (with a safe message) rather than thrown.
 */
export async function indexSource(source: KnowledgeSourceRow): Promise<KnowledgeSourceRow> {
  const db = getDb();
  await db
    .update(knowledgeSources)
    .set({ status: "processing", errorMessage: null, updatedAt: new Date() })
    .where(and(eq(knowledgeSources.id, source.id), eq(knowledgeSources.workspaceId, source.workspaceId)));
  await db
    .delete(knowledgeChunks)
    .where(and(eq(knowledgeChunks.sourceId, source.id), eq(knowledgeChunks.workspaceId, source.workspaceId)));

  try {
    const pieces = chunkText(source.rawText);
    if (pieces.length === 0) {
      throw new Error("No readable text was found to index.");
    }
    for (let offset = 0; offset < pieces.length; offset += CHUNK_INSERT_BATCH) {
      const batch = pieces.slice(offset, offset + CHUNK_INSERT_BATCH).map((content, index) => ({
        id: newId("chk"),
        workspaceId: source.workspaceId,
        sourceId: source.id,
        chunkIndex: offset + index,
        content,
        charCount: content.length,
      }));
      await db.insert(knowledgeChunks).values(batch);
    }
    await db
      .update(knowledgeSources)
      .set({ status: "ready", chunkCount: pieces.length, errorMessage: null, updatedAt: new Date() })
      .where(and(eq(knowledgeSources.id, source.id), eq(knowledgeSources.workspaceId, source.workspaceId)));
  } catch (error) {
    console.error("[cortex] Knowledge indexing failed:", error instanceof Error ? error.message : error);
    const safeMessage =
      error instanceof Error ? error.message.slice(0, 300) : "Indexing failed unexpectedly.";
    await db
      .update(knowledgeSources)
      .set({ status: "failed", chunkCount: 0, errorMessage: safeMessage, updatedAt: new Date() })
      .where(and(eq(knowledgeSources.id, source.id), eq(knowledgeSources.workspaceId, source.workspaceId)));
  }

  return getSourceRow(source.workspaceId, source.id);
}

export async function createTextSource(input: {
  workspaceId: string;
  userId: string;
  type: "text" | "faq";
  title: string;
  rawText: string;
}): Promise<KnowledgeSourceRow> {
  const now = new Date();
  const id = newId("ks");
  await getDb()
    .insert(knowledgeSources)
    .values({
      id,
      workspaceId: input.workspaceId,
      type: input.type,
      title: input.title,
      rawText: input.rawText,
      status: "pending",
      createdBy: input.userId,
      createdAt: now,
      updatedAt: now,
    });
  return indexSource(await getSourceRow(input.workspaceId, id));
}

export async function createUrlSource(input: {
  workspaceId: string;
  userId: string;
  url: string;
  title?: string;
  deps?: FetchDeps;
}): Promise<KnowledgeSourceRow> {
  const document = await fetchUrlDocument(input.url, input.deps);
  const now = new Date();
  const id = newId("ks");
  await getDb()
    .insert(knowledgeSources)
    .values({
      id,
      workspaceId: input.workspaceId,
      type: "url",
      title: input.title?.trim() || document.title,
      sourceUrl: document.finalUrl,
      rawText: document.text,
      status: "pending",
      createdBy: input.userId,
      createdAt: now,
      updatedAt: now,
    });
  return indexSource(await getSourceRow(input.workspaceId, id));
}

export async function createFileSource(input: {
  workspaceId: string;
  userId: string;
  filename: string;
  mimeType: string | null;
  title?: string;
  rawText: string;
}): Promise<KnowledgeSourceRow> {
  const now = new Date();
  const id = newId("ks");
  const fallbackTitle = input.filename.replace(/\.[^.]+$/, "") || input.filename;
  await getDb()
    .insert(knowledgeSources)
    .values({
      id,
      workspaceId: input.workspaceId,
      type: "file",
      title: (input.title?.trim() || fallbackTitle).slice(0, 120),
      originalFilename: input.filename.slice(0, 255),
      mimeType: input.mimeType ? input.mimeType.slice(0, 120) : null,
      rawText: input.rawText,
      status: "pending",
      createdBy: input.userId,
      createdAt: now,
      updatedAt: now,
    });
  return indexSource(await getSourceRow(input.workspaceId, id));
}

export async function reingestSource(
  source: KnowledgeSourceRow,
  deps: FetchDeps = {},
): Promise<KnowledgeSourceRow> {
  if (source.type === "url") {
    if (!source.sourceUrl) {
      throw Errors.unprocessable("KNOWLEDGE_FETCH_FAILED", "This source has no URL to re-import.");
    }
    const document = await fetchUrlDocument(source.sourceUrl, deps);
    await getDb()
      .update(knowledgeSources)
      .set({ rawText: document.text, sourceUrl: document.finalUrl, updatedAt: new Date() })
      .where(and(eq(knowledgeSources.id, source.id), eq(knowledgeSources.workspaceId, source.workspaceId)));
    const refreshed = await getSourceRow(source.workspaceId, source.id);
    return indexSource(refreshed);
  }
  return indexSource(source);
}

export async function deleteSource(workspaceId: string, sourceId: string): Promise<void> {
  const source = await getSourceRow(workspaceId, sourceId);
  const db = getDb();
  await db
    .delete(knowledgeChunks)
    .where(and(eq(knowledgeChunks.sourceId, source.id), eq(knowledgeChunks.workspaceId, workspaceId)));
  await db
    .delete(knowledgeSources)
    .where(and(eq(knowledgeSources.id, source.id), eq(knowledgeSources.workspaceId, workspaceId)));
}
