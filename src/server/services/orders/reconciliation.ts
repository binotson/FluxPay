import "server-only";
import { and, asc, eq, inArray, isNotNull, lte } from "drizzle-orm";
import { providerTransactions, webhookEvents } from "@/server/db/schema";
import type { Database } from "@/server/db/types";
import type { VtuProvider } from "@/server/integrations/vtu/vtu-provider";
import { logger } from "@/server/observability/logger";
import { applyOutcome, expireStaleQuotes, fromQuery } from "./order-service";

/**
 * Background reconciliation (no Redis: Postgres row locks).
 *
 *  - Supplier webhooks only bring the next status query forward; their body
 *    is never trusted (Paybeta signs only the reference).
 *  - Due attempts are claimed with FOR UPDATE SKIP LOCKED and leased for a few
 *    minutes, so several workers can run without double-processing.
 *  - Each claimed attempt is queried with its ORIGINAL reference and resolved
 *    by applyOutcome (delivered → settle; confirmed failure → refund;
 *    otherwise re-check later). Nothing is ever re-purchased here.
 */

const LEASE_MS = 5 * 60_000;
const OPEN_STATUSES = ["SUBMITTING", "SUBMITTED", "PENDING", "UNKNOWN"] as const;

export interface WorkerDeps {
  db: Database;
  vtu: VtuProvider;
  now: () => Date;
}

/** Supplier webhooks → make the matching attempt due now. */
export async function processSupplierWebhooks(d: WorkerDeps, limit = 100): Promise<{ processed: number; ignored: number }> {
  const source = d.vtu.code.toLowerCase();
  let processed = 0;
  let ignored = 0;
  await d.db.transaction(async (tx) => {
    const events = await tx
      .select()
      .from(webhookEvents)
      .where(and(eq(webhookEvents.source, source), eq(webhookEvents.status, "RECEIVED")))
      .orderBy(asc(webhookEvents.receivedAt))
      .limit(limit)
      .for("update", { skipLocked: true });
    const now = d.now();
    for (const ev of events) {
      const reference = (ev.payload as { reference?: unknown }).reference;
      const due = typeof reference === "string"
        ? await tx
            .update(providerTransactions)
            .set({ nextCheckAt: now })
            .where(and(eq(providerTransactions.requestReference, reference), inArray(providerTransactions.status, [...OPEN_STATUSES])))
            .returning({ id: providerTransactions.id })
        : [];
      await tx
        .update(webhookEvents)
        .set({ status: due.length ? "PROCESSED" : "IGNORED", processedAt: now, attempts: ev.attempts + 1 })
        .where(eq(webhookEvents.id, ev.id));
      if (due.length) processed += 1;
      else ignored += 1;
    }
  });
  return { processed, ignored };
}

/** Claim due attempts and push their next check out by a lease (crash safety). */
export async function claimDueAttempts(d: WorkerDeps, limit = 20) {
  const now = d.now();
  return d.db.transaction(async (tx) => {
    const due = await tx
      .select({ id: providerTransactions.id, requestReference: providerTransactions.requestReference, submittedAt: providerTransactions.submittedAt })
      .from(providerTransactions)
      .where(
        and(
          inArray(providerTransactions.status, [...OPEN_STATUSES]),
          isNotNull(providerTransactions.nextCheckAt),
          lte(providerTransactions.nextCheckAt, now),
        ),
      )
      .orderBy(asc(providerTransactions.nextCheckAt))
      .limit(limit)
      .for("update", { skipLocked: true });
    if (due.length) {
      await tx
        .update(providerTransactions)
        .set({ nextCheckAt: new Date(now.getTime() + LEASE_MS) })
        .where(inArray(providerTransactions.id, due.map((r) => r.id)));
    }
    return due;
  });
}

export interface CheckSummary {
  checked: number;
  delivered: number;
  failed: number;
  inconclusive: number;
  errors: number;
}

export async function runDueChecks(d: WorkerDeps, limit = 20): Promise<CheckSummary> {
  const summary: CheckSummary = { checked: 0, delivered: 0, failed: 0, inconclusive: 0, errors: 0 };
  if (!d.vtu.configured) return summary;
  for (const attempt of await claimDueAttempts(d, limit)) {
    summary.checked += 1;
    try {
      const result = await d.vtu.queryTransaction(attempt.requestReference);
      const resolution = fromQuery(result, attempt.submittedAt, d.now());
      await applyOutcome(d, attempt.id, resolution, "worker");
      if (resolution.kind === "DELIVERED") summary.delivered += 1;
      else if (resolution.kind === "FAILED") summary.failed += 1;
      else summary.inconclusive += 1;
    } catch (err) {
      summary.errors += 1;
      logger.error("reconciliation check failed", { attemptId: attempt.id, error: err instanceof Error ? err.message : "unknown" });
    }
  }
  return summary;
}

export interface TickSummary {
  quotesExpired: number;
  webhooks: { processed: number; ignored: number };
  checks: CheckSummary;
}

/** One pass of the order worker. Safe to run concurrently and repeatedly. */
export async function orderWorkerTick(d: WorkerDeps): Promise<TickSummary> {
  const quotesExpired = await expireStaleQuotes(d.db, d.now());
  const webhooks = await processSupplierWebhooks(d);
  const checks = await runDueChecks(d);
  return { quotesExpired, webhooks, checks };
}
