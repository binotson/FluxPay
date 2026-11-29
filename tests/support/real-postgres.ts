/**
 * A real, multi-connection PostgreSQL for concurrency tests (PGlite is
 * single-connection, so it cannot prove behaviour under races).
 *
 *  - If TEST_DATABASE_URL is set (a Neon *test* branch), a fresh, uniquely
 *    named database is created on that server for this run and dropped after.
 *  - Otherwise a local PostgreSQL 17 is started with `embedded-postgres`
 *    (dev dependency; free, no network service) in a temporary directory.
 *
 * All production migrations are applied, so the same triggers, constraints
 * and deferred checks are exercised as in production.
 */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client, Pool } from "pg";
import * as schema from "@/server/db/schema";
import type { Database } from "@/server/db/types";

export interface RealPostgres {
  pool: Pool;
  db: Database;
  url: string;
  close(): Promise<void>;
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      srv.close(() => (typeof addr === "object" && addr ? resolve(addr.port) : reject(new Error("no port"))));
    });
  });
}

function withDatabase(url: string, database: string): string {
  const u = new URL(url);
  u.pathname = `/${database}`;
  return u.toString();
}

async function createDatabaseOn(adminUrl: string, name: string) {
  const c = new Client({ connectionString: adminUrl });
  await c.connect();
  try {
    // UTF-8 like Neon, regardless of the host's locale (Windows defaults to WIN1252).
    await c.query(`CREATE DATABASE "${name}" ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C' TEMPLATE template0`);
  } finally {
    await c.end();
  }
}

async function dropDatabaseOn(adminUrl: string, name: string) {
  const c = new Client({ connectionString: adminUrl });
  await c.connect();
  try {
    await c.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  } finally {
    await c.end();
  }
}

async function migrateAndConnect(url: string, poolSize: number) {
  const migrator = new Client({ connectionString: url });
  await migrator.connect();
  try {
    await migrate(drizzle(migrator), { migrationsFolder: "drizzle" });
  } finally {
    await migrator.end();
  }
  const pool = new Pool({ connectionString: url, max: poolSize });
  const db = drizzle(pool, { schema }) as unknown as Database;
  return { pool, db };
}

export async function startRealPostgres(opts: { poolSize?: number } = {}): Promise<RealPostgres> {
  const poolSize = opts.poolSize ?? 20;
  const dbName = `fluxpay_test_${randomBytes(4).toString("hex")}`;

  const external = process.env.TEST_DATABASE_URL;
  if (external) {
    await createDatabaseOn(external, dbName);
    const url = withDatabase(external, dbName);
    const { pool, db } = await migrateAndConnect(url, poolSize);
    return {
      pool,
      db,
      url,
      async close() {
        await pool.end();
        await dropDatabaseOn(external, dbName);
      },
    };
  }

  const { default: EmbeddedPostgres } = await import("embedded-postgres");
  const dir = await mkdtemp(path.join(tmpdir(), "fluxpay-pg-"));
  const port = await freePort();
  const password = randomBytes(12).toString("hex");
  const pg = new EmbeddedPostgres({
    databaseDir: dir,
    port,
    user: "postgres",
    password,
    // We remove the directory ourselves: on Windows the server can hold
    // files for a moment after stopping.
    persistent: true,
    initdbFlags: ["--encoding=UTF8", "--locale=C"],
    onLog: () => {},
    onError: () => {},
  });
  await pg.initialise();
  await pg.start();

  const adminUrl = `postgresql://postgres:${password}@127.0.0.1:${port}/postgres`;
  await createDatabaseOn(adminUrl, dbName);
  const url = withDatabase(adminUrl, dbName);
  const { pool, db } = await migrateAndConnect(url, poolSize);

  return {
    pool,
    db,
    url,
    async close() {
      await pool.end();
      await pg.stop();
      await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => undefined);
    },
  };
}
