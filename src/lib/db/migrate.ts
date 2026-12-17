import path from "node:path";
import { migrate } from "drizzle-orm/libsql/migrator";
import { getDb } from "./client";

/** Applies all SQL migrations in ./drizzle to the configured database. */
export async function runMigrations(migrationsFolder = path.resolve(process.cwd(), "drizzle")): Promise<void> {
  await migrate(getDb(), { migrationsFolder });
}
