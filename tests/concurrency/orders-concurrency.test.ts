/**
 * Purchases under real concurrency (multi-connection PostgreSQL 17) with a
 * SIMULATED supplier: double-taps, many orders racing one balance, several
 * workers racing the same pending purchases, and the submit path racing
 * the worker.
 */
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { providerTransactions } from "@/server/db/schema";
import type { Database } from "@/server/db/types";
import { ApiError } from "@/server/http/response";
import { verifyLedger } from "@/server/services/ledger/verify";
import { applyOutcome, confirmOrder, createQuote } from "@/server/services/orders/order-service";
import { orderWorkerTick } from "@/server/services/orders/reconciliation";
import { SimulatedVtuProvider } from "../support/fake-vtu";
import { createUser, fund, query, walletBalance } from "../support/money-fixtures";
import { standardCatalogue } from "../support/order-fixtures";
import { startRealPostgres, type RealPostgres } from "../support/real-postgres";

let pg: RealPostgres;
let db: Database;
let vtu: SimulatedVtuProvider;
let clock: Date;
const d = () => ({ db, vtu, now: () => clock });

beforeAll(async () => {
  pg = await startRealPostgres({ poolSize: 20 });
  db = pg.db;
  vtu = new SimulatedVtuProvider();
  clock = new Date("2026-11-29T10:00:00Z");
  await standardCatalogue(db, vtu, await createUser(db, "CADMIN"));
}, 120_000);

afterAll(async () => {
  await pg?.close();
}, 60_000);

async function quoteAirtime(userId: string, amountKobo = 10_000n) {
  return createQuote(d(), { userId, productSlug: "mtn-airtime", destination: "08031234567", amountKobo });
}

describe("concurrent purchases", () => {
  it("a double-tap (10 confirms, same key) buys and charges once", async () => {
    const user = await createUser(db, "DTAP");
    await fund(db, user, 100_000n);
    const q = await quoteAirtime(user, 20_000n);
    const before = vtu.purchases.length;

    const results = await Promise.allSettled(
      Array.from({ length: 10 }, () => confirmOrder(d(), { userId: user, orderId: q.id, idempotencyKey: "double-tap-key-0000001" })),
    );
    expect(results.filter((r) => r.status === "rejected").map((r) => String((r as PromiseRejectedResult).reason))).toEqual([]);
    expect(vtu.purchases.length - before).toBe(1);
    expect(await walletBalance(db, user)).toBe(80_000n);
  });

  it("15 different purchases racing a balance that covers 6: exactly 6 are bought", async () => {
    const user = await createUser(db, "RACE");
    await fund(db, user, 60_000n);
    const quotes = await Promise.all(Array.from({ length: 15 }, () => quoteAirtime(user, 10_000n)));
    const before = vtu.purchases.length;

    const results = await Promise.allSettled(
      quotes.map((q, i) => confirmOrder(d(), { userId: user, orderId: q.id, idempotencyKey: `race-key-${i}-0000000000` })),
    );
    const ok = results.filter((r) => r.status === "fulfilled");
    const codes = results.filter((r) => r.status === "rejected").map((r) => ((r as PromiseRejectedResult).reason as ApiError).code);
    expect(ok).toHaveLength(6);
    expect(codes.every((c) => c === "INSUFFICIENT_FUNDS")).toBe(true);
    expect(vtu.purchases.length - before).toBe(6);
    expect(await walletBalance(db, user)).toBe(0n);
  });
});

describe("concurrent reconciliation", () => {
  it("3 workers racing 20 pending purchases settle each exactly once and never re-purchase", async () => {
    const user = await createUser(db, "WORKERS");
    await fund(db, user, 1_000_000n);
    const orig = vtu.purchase.bind(vtu);
    vtu.purchase = async (input) => {
      vtu.purchases.push(input);
      return { status: "UNKNOWN", reason: "network" };
    };
    const quotes = [];
    for (let i = 0; i < 20; i++) quotes.push(await quoteAirtime(user, 10_000n));
    for (const [i, q] of quotes.entries()) await confirmOrder(d(), { userId: user, orderId: q.id, idempotencyKey: `worker-key-${i}-000000000` });
    vtu.purchase = orig;
    const purchasesBefore = vtu.purchases.length;

    // Half delivered, half confirmed failed (after the not-found grace).
    const attempts = await db.select().from(providerTransactions).where(sql`${providerTransactions.orderId} IN ${quotes.map((q) => q.id)}`);
    attempts.forEach((a, i) =>
      vtu.queryOutcomes.set(
        a.requestReference,
        i % 2 === 0 ? { status: "SUCCESSFUL", providerTransactionId: `OK${i}`, chargedKobo: 9_700n, token: null, units: null } : { status: "FAILED", message: "failed" },
      ),
    );
    clock = new Date(clock.getTime() + 15 * 60_000);

    const ticks = await Promise.allSettled([orderWorkerTick(d()), orderWorkerTick(d()), orderWorkerTick(d())]);
    expect(ticks.filter((t) => t.status === "rejected")).toEqual([]);
    const checked = ticks.reduce((s, t) => s + (t.status === "fulfilled" ? t.value.checks.checked : 0), 0);
    expect(checked).toBe(20); // each attempt claimed by exactly one worker

    expect(vtu.purchases.length).toBe(purchasesBefore); // nothing re-purchased
    const [counts] = await query<{ settled: number; reversed: number }>(
      db,
      sql`SELECT count(*) FILTER (WHERE type = 'PURCHASE_SETTLEMENT')::int AS settled,
                 count(*) FILTER (WHERE type = 'PURCHASE_REVERSAL')::int AS reversed
            FROM ledger_transactions WHERE order_id IN ${quotes.map((q) => q.id)}`,
    );
    expect(counts).toEqual({ settled: 10, reversed: 10 });
    expect(await walletBalance(db, user)).toBe(1_000_000n - 10n * 10_000n);
  });

  it("the submit path and a worker resolving the same purchase at once settle it once", async () => {
    const user = await createUser(db, "SUBRACE");
    await fund(db, user, 100_000n);
    const q = await quoteAirtime(user, 10_000n);
    const orig = vtu.purchase.bind(vtu);
    vtu.purchase = async () => ({ status: "UNKNOWN", reason: "network" });
    await confirmOrder(d(), { userId: user, orderId: q.id, idempotencyKey: "subrace-key-000000001" });
    vtu.purchase = orig;
    const [pt] = await db.select().from(providerTransactions).where(eq(providerTransactions.orderId, q.id));

    const delivered = { kind: "DELIVERED" as const, delivery: { providerTransactionId: "X", chargedKobo: 9_700n, token: null, units: null } };
    const results = await Promise.allSettled(Array.from({ length: 6 }, (_, i) => applyOutcome(d(), pt!.id, delivered, i % 2 ? "worker" : "submit")));
    expect(results.filter((r) => r.status === "rejected")).toEqual([]);
    const [row] = await query<{ n: number }>(db, sql`SELECT count(*)::int AS n FROM ledger_transactions WHERE order_id = ${q.id} AND type = 'PURCHASE_SETTLEMENT'`);
    expect(row!.n).toBe(1);
  });

  it("leaves the ledger consistent", async () => {
    expect((await verifyLedger(db)).issues).toEqual([]);
  });
});
