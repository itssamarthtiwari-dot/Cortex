import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createClient, type Client } from "@libsql/client";
import { drizzle, type LibSQLDatabase } from "drizzle-orm/libsql";
import * as schema from "./schema";

export type Db = LibSQLDatabase<typeof schema>;

type DbEntry = { client: Client; db: Db };

// Cache on globalThis so Next.js dev hot-reloads and route bundles share one client.
const globalCache = globalThis as unknown as { __cortexDbClients?: Map<string, DbEntry> };

function cache(): Map<string, DbEntry> {
  if (!globalCache.__cortexDbClients) {
    globalCache.__cortexDbClients = new Map();
  }
  return globalCache.__cortexDbClients;
}

export const DEFAULT_DATABASE_URL = "file:./data/cortex.db";

/**
 * Normalises a DATABASE_URL. Local file URLs are resolved against the current
 * working directory and their parent directory is created if needed, so
 * `file:./data/cortex.db` works on every platform. Remote libSQL URLs pass
 * through unchanged.
 */
export function normalizeDatabaseUrl(raw: string): string {
  const url = raw.trim();
  if (!url) {
    throw new Error("DATABASE_URL is empty.");
  }
  if (!url.startsWith("file:")) {
    return url;
  }
  if (url === "file::memory:" || url === "file:memory:") {
    return "file::memory:";
  }
  if (url.startsWith("file://")) {
    const filePath = fileURLToPath(url);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    return pathToFileURL(filePath).href;
  }
  const relativePath = url.slice("file:".length);
  const absolutePath = path.resolve(process.cwd(), relativePath);
  fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
  return pathToFileURL(absolutePath).href;
}

export function getDb(): Db {
  const rawUrl = process.env.DATABASE_URL?.trim() || DEFAULT_DATABASE_URL;
  const url = normalizeDatabaseUrl(rawUrl);
  const authToken = process.env.DATABASE_AUTH_TOKEN?.trim() || undefined;
  const cacheKey = `${url}|${authToken ?? ""}`;

  const existing = cache().get(cacheKey);
  if (existing) {
    return existing.db;
  }

  const client = createClient({ url, authToken });
  const db = drizzle(client, { schema });
  cache().set(cacheKey, { client, db });
  return db;
}

/** Closes every cached client. Used by scripts and tests. */
export async function closeAllDbClients(): Promise<void> {
  const entries = [...cache().values()];
  cache().clear();
  for (const entry of entries) {
    try {
      await entry.client.close();
    } catch {
      // Closing an already-closed client is not an error worth surfacing.
    }
  }
}
