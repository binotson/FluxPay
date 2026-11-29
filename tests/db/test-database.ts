/**
 * In-process PostgreSQL (PGlite, real Postgres compiled to WASM) with all
 * migrations applied. Used for schema/constraint/trigger tests that must
 * run without network credentials.
 *
 * NOTE: PGlite is single-connection, so true concurrency tests run against
 * a Neon test branch instead (TEST_DATABASE_URL) — see TESTING.md.
 */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "@/server/db/schema";

export async function createTestDatabase() {
  const client = new PGlite();
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder: "drizzle" });
  return { client, db };
}

export type TestDatabase = Awaited<ReturnType<typeof createTestDatabase>>;
