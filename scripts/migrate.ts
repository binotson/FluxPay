/**
 * Apply pending Drizzle migrations.
 *
 *   npm run db:migrate              # development / test
 *   npm run db:migrate -- --confirm-production   # required when APP_ENV=production
 *
 * Never run automatically on application start. Review the SQL in ./drizzle
 * (and take a Neon branch/backup) before migrating production.
 */
import "dotenv/config";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";

async function main() {
  const appEnv = process.env.APP_ENV ?? "development";
  const url = process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL_UNPOOLED (or DATABASE_URL) is not set");

  if (appEnv === "production" && !process.argv.includes("--confirm-production")) {
    throw new Error("Refusing to migrate production without --confirm-production");
  }

  const host = new URL(url).host;
  console.log(`Applying migrations (APP_ENV=${appEnv}, host=${host}) …`);

  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    await migrate(drizzle(client), { migrationsFolder: "./drizzle" });
    console.log("Migrations applied.");
  } finally {
    await client.end();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
