import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, afterEach, beforeEach, vi } from "vitest";
import { applyBaselineEnv } from "./helpers/env";
import { resetDatabase } from "./helpers/db";
import { resetRateLimits } from "@/lib/security/rate-limit";
import { closeAllDbClients } from "@/lib/db/client";
import { runMigrations } from "@/lib/db/migrate";

const TEST_DB_PATH = path.join(
  os.tmpdir(),
  "cortex-tests",
  `db-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.db`,
);

process.env.DATABASE_URL = pathToFileURL(TEST_DB_PATH).href;
process.env.DATABASE_AUTH_TOKEN = "";
// NODE_ENV is typed as readonly in @types/node; tests always run in test mode.
(process.env as Record<string, string>).NODE_ENV = "test";
applyBaselineEnv();

await runMigrations();

beforeEach(async () => {
  applyBaselineEnv();
  resetRateLimits();
  await resetDatabase();
});

afterEach(() => {
  vi.unstubAllGlobals();
  applyBaselineEnv();
  resetRateLimits();
});

afterAll(async () => {
  await closeAllDbClients();
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    try {
      fs.rmSync(`${TEST_DB_PATH}${suffix}`, { force: true });
    } catch {
      // Temp files are best-effort cleanup.
    }
  }
});
