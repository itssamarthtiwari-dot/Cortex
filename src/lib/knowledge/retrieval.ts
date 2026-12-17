import { and, eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { knowledgeChunks, knowledgeSources } from "@/lib/db/schema";
import { tokenize } from "./tokenize";

export type RetrievedChunk = {
  sourceId: string;
  sourceTitle: string;
  chunkIndex: number;
  content: string;
  score: number;
};

const BM25_K1 = 1.5;
const BM25_B = 0.75;

/**
 * Lexical BM25 retrieval over ready knowledge chunks of one workspace.
 * No external service or credential is needed. Results never cross workspace
 * boundaries and never include failed/deleted sources.
 */
export async function retrieveChunks(
  workspaceId: string,
  query: string,
  limit = 4,
): Promise<RetrievedChunk[]> {
  const queryTokens = tokenize(query);
  if (queryTokens.length === 0) return [];

  const rows = await getDb()
    .select({
      id: knowledgeChunks.id,
      sourceId: knowledgeChunks.sourceId,
      chunkIndex: knowledgeChunks.chunkIndex,
      content: knowledgeChunks.content,
      sourceTitle: knowledgeSources.title,
    })
    .from(knowledgeChunks)
    .innerJoin(knowledgeSources, eq(knowledgeChunks.sourceId, knowledgeSources.id))
    .where(
      and(
        eq(knowledgeChunks.workspaceId, workspaceId),
        eq(knowledgeSources.workspaceId, workspaceId),
        eq(knowledgeSources.status, "ready"),
      ),
    );

  if (rows.length === 0) return [];

  const docs = rows.map((row) => {
    const tokens = tokenize(row.content);
    const termFrequency = new Map<string, number>();
    for (const token of tokens) {
      termFrequency.set(token, (termFrequency.get(token) ?? 0) + 1);
    }
    return { row, termFrequency, length: tokens.length };
  });

  const docCount = docs.length;
  const averageLength = docs.reduce((sum, doc) => sum + doc.length, 0) / docCount || 1;

  const documentFrequency = new Map<string, number>();
  for (const doc of docs) {
    for (const term of new Set(doc.termFrequency.keys())) {
      documentFrequency.set(term, (documentFrequency.get(term) ?? 0) + 1);
    }
  }

  const uniqueQueryTerms = [...new Set(queryTokens)];
  const scored = docs
    .map((doc) => {
      let score = 0;
      for (const term of uniqueQueryTerms) {
        const tf = doc.termFrequency.get(term);
        if (!tf) continue;
        const df = documentFrequency.get(term) ?? 0;
        const idf = Math.log(1 + (docCount - df + 0.5) / (df + 0.5));
        const normalization = tf + BM25_K1 * (1 - BM25_B + (BM25_B * doc.length) / averageLength);
        score += idf * ((tf * (BM25_K1 + 1)) / normalization);
      }
      return { ...doc.row, score };
    })
    .filter((row) => row.score > 0)
    .sort(
      (a, b) =>
        b.score - a.score ||
        a.sourceId.localeCompare(b.sourceId) ||
        a.chunkIndex - b.chunkIndex,
    )
    .slice(0, Math.max(1, limit));

  return scored.map((row) => ({
    sourceId: row.sourceId,
    sourceTitle: row.sourceTitle,
    chunkIndex: row.chunkIndex,
    content: row.content,
    score: Math.round(row.score * 1000) / 1000,
  }));
}
