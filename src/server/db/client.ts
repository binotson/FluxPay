import "server-only";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { getEnv } from "@/server/config/env";
import { logger } from "@/server/observability/logger";
import * as schema from "./schema";
import type { Database } from "./types";

/**
 * node-postgres Pool → Neon (pooled endpoint).
 * Interactive transactions with SELECT … FOR UPDATE are supported, which the
 * wallet engine depends on (the neon-http driver cannot do this).
 *
 * One pool per process; reused across hot reloads in development.
 */

export type { Database } from "./types";

type GlobalWithDb = typeof globalThis & { __fluxpayPool?: Pool; __fluxpayDb?: Database };
const g = globalThis as GlobalWithDb;

function createPool(): Pool {
  const env = getEnv();
  const pool = new Pool({
    connectionString: env.DATABASE_URL,
    max: env.DATABASE_POOL_MAX,
    // Keep a few connections open even when idle: opening one costs seconds.
    min: Math.min(WARM_CONNECTIONS, env.DATABASE_POOL_MAX),
    // New connections to managed Postgres can be slow (TLS + auth round trips,
    // compute wake-up: measured 4.5–8 s from a distant region), so keep warm
    // connections for a while and allow a slow handshake.
    idleTimeoutMillis: 300_000,
    connectionTimeoutMillis: 30_000,
    // Managed Postgres (Neon) drops idle TCP connections; keepalive detects it early.
    keepAlive: true,
    // Probe idle sockets after 10 s (the OS default is ~2 hours) so a link
    // dropped by the network is noticed and evicted while idle, instead of
    // failing the next query with "Connection terminated unexpectedly".
    keepAliveInitialDelayMillis: 10_000,
    // Bound runaway statements; financial transactions must be short.
    statement_timeout: 15_000,
    idle_in_transaction_session_timeout: 20_000,
    application_name: `fluxpay-${env.APP_ENV}`,
  });
  pool.on("error", (err) => {
    logger.error("postgres pool error", { err: { name: err.name, message: err.message } });
  });
  return pool;
}

/** Connections opened at startup; a page's parallel queries use about this many. */
const WARM_CONNECTIONS = 4;

/**
 * Open the warm connections in parallel so the first requests don't each pay
 * the slow handshake. Best effort: failures are logged, never thrown.
 */
export async function warmPool(): Promise<void> {
  const pool = getPool();
  const n = Math.min(WARM_CONNECTIONS, getEnv().DATABASE_POOL_MAX);
  const started = Date.now();
  const clients = await Promise.allSettled(Array.from({ length: n }, () => pool.connect()));
  let opened = 0;
  for (const c of clients) {
    if (c.status === "fulfilled") {
      opened += 1;
      c.value.release();
    }
  }
  if (opened < n) logger.warn("database pool warm-up incomplete", { opened, wanted: n });
  else logger.info("database pool warm", { connections: opened, ms: Date.now() - started });
}

export function getPool(): Pool {
  g.__fluxpayPool ??= createPool();
  return g.__fluxpayPool;
}

export function getDb(): Database {
  g.__fluxpayDb ??= drizzle(getPool(), { schema });
  return g.__fluxpayDb;
}

/** Lightweight readiness probe. */
/** 10 s: serverless Postgres (Neon) can take several seconds to resume from idle. */
export async function pingDatabase(timeoutMs = 10_000): Promise<{ ok: boolean; latencyMs: number }> {
  const started = Date.now();
  try {
    await Promise.race([
      getPool().query("SELECT 1"),
      new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), timeoutMs)),
    ]);
    return { ok: true, latencyMs: Date.now() - started };
  } catch {
    return { ok: false, latencyMs: Date.now() - started };
  }
}
