/**
 * Background worker (same codebase, separate process; Postgres only, no Redis).
 *
 *   npm run worker            # long-running loop
 *   npm run worker -- --once  # one pass (for cron-style schedulers)
 *
 * Every 30 s : expire quotes, process supplier webhooks, re-check pending purchases.
 * Every 10 min: re-verify pending wallet-funding payments.
 * Every 6 h   : sync the supplier catalogue (one worker at a time: advisory lock).
 * Safe to run several copies: work is claimed with FOR UPDATE SKIP LOCKED.
 */
import "./load-env";
import { sql } from "drizzle-orm";
import { deps } from "@/server/container";
import { getPool } from "@/server/db/client";
import { logger } from "@/server/observability/logger";
import { syncSupplierCatalogue } from "@/server/services/catalogue/supplier-sync";
import { orderWorkerTick } from "@/server/services/orders/reconciliation";
import { reconcilePendingPayments } from "@/server/services/payments/funding-service";

const ORDER_EVERY_MS = 30_000;
const PAYMENTS_EVERY_MS = 10 * 60_000;
const SYNC_EVERY_MS = 6 * 3_600_000;
const SYNC_LOCK = 774_201; // arbitrary advisory lock id

let stopping = false;
const last = { payments: 0, sync: 0 };

async function withAdvisoryLock(id: number, fn: () => Promise<void>) {
  const d = deps();
  const res = (await d.db.execute(sql`SELECT pg_try_advisory_lock(${id}) AS ok`)) as unknown as { rows: { ok: boolean }[] };
  if (!res.rows[0]?.ok) return;
  try {
    await fn();
  } finally {
    await d.db.execute(sql`SELECT pg_advisory_unlock(${id})`);
  }
}

async function pass() {
  const d = deps();
  const now = Date.now();
  try {
    const t = await orderWorkerTick(d);
    if (t.quotesExpired || t.webhooks.processed || t.checks.checked) logger.info("order worker tick", { ...t });
  } catch (err) {
    logger.error("order worker tick failed", { error: err instanceof Error ? err.message : "unknown" });
  }
  if (d.payments.configured && now - last.payments >= PAYMENTS_EVERY_MS) {
    last.payments = now;
    try {
      const s = await reconcilePendingPayments(d);
      if (s.checked) logger.info("payments reconciled", { ...s });
    } catch (err) {
      logger.error("payment reconciliation failed", { error: err instanceof Error ? err.message : "unknown" });
    }
  }
  if (d.vtu.configured && now - last.sync >= SYNC_EVERY_MS) {
    last.sync = now;
    await withAdvisoryLock(SYNC_LOCK, async () => {
      try {
        await syncSupplierCatalogue(d.db, d.vtu, d.now());
      } catch (err) {
        logger.error("catalogue sync failed", { error: err instanceof Error ? err.message : "unknown" });
      }
    });
  }
}

async function main() {
  const once = process.argv.includes("--once");
  for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => (stopping = true));
  logger.info("worker started", { once });
  do {
    await pass();
    if (once) break;
    for (let waited = 0; waited < ORDER_EVERY_MS && !stopping; waited += 1_000) {
      await new Promise((r) => setTimeout(r, 1_000));
    }
  } while (!stopping);
  logger.info("worker stopped");
}

main()
  .catch((err: unknown) => {
    logger.error("worker crashed", { error: err instanceof Error ? err.message : "unknown" });
    process.exitCode = 1;
  })
  .finally(() => getPool().end());
