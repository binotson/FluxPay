import "./scripts/load-env";
import { defineConfig } from "drizzle-kit";

/**
 * Migrations are generated from src/server/db/schema and stored in ./drizzle.
 * They are applied with `npm run db:migrate` (never automatically on app start).
 * The unpooled URL is preferred for DDL, because PgBouncer transaction pooling
 * is unsuitable for migrations.
 */
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/server/db/schema/index.ts",
  out: "./drizzle",
  strict: true,
  verbose: true,
  dbCredentials: {
    url: process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL || "",
  },
});
