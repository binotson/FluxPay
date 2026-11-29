/**
 * Audit the ledger: recompute every balance from the immutable entries and
 * check the business invariants (see src/server/services/ledger/verify.ts).
 *
 *   npm run ledger:verify
 *
 * Read-only. Exits 1 if any issue is found, so it can run from cron/CI.
 */
import "dotenv/config";
import { drizzle } from "drizzle-orm/node-postgres";
import { Client } from "pg";
import * as schema from "@/server/db/schema";
import type { Database } from "@/server/db/types";
import { verifyLedger } from "@/server/services/ledger/verify";

async function main() {
  const url = process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL_UNPOOLED (or DATABASE_URL) is not set");
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    // A consistent snapshot of the whole ledger.
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const report = await verifyLedger(drizzle(client, { schema }) as unknown as Database);
    await client.query("COMMIT");
    console.log(JSON.stringify(report, null, 2));
    if (!report.ok) process.exitCode = 1;
  } finally {
    await client.end();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
