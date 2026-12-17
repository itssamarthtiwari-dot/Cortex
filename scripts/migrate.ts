/**
 * Applies pending Drizzle migrations. Run via `npm run db:migrate` (also runs
 * automatically before `npm run dev`). Loads .env.local / .env if present.
 */
import fs from "node:fs";
import path from "node:path";

async function main() {
  for (const file of [".env.local", ".env"]) {
    const envPath = path.resolve(process.cwd(), file);
    if (fs.existsSync(envPath)) {
      process.loadEnvFile(envPath);
      break;
    }
  }

  const { runMigrations } = await import("../src/lib/db/migrate");
  const { closeAllDbClients } = await import("../src/lib/db/client");
  const target = process.env.DATABASE_URL?.trim() || "file:./data/cortex.db";
  try {
    await runMigrations();
    // Never print credentials: for remote URLs show only the scheme + host.
    if (target.startsWith("file:")) {
      console.log(`Migrations applied to local database ${target}`);
    } else {
      try {
        const parsed = new URL(target);
        console.log(`Migrations applied to ${parsed.protocol}//${parsed.host}`);
      } catch {
        console.log("Migrations applied.");
      }
    }
  } finally {
    await closeAllDbClients();
  }
}

main().catch((error) => {
  console.error("Migration failed:", error instanceof Error ? error.message : error);
  process.exit(1);
});
