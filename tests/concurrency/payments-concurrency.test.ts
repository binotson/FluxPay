/**
 * Funding confirmations racing on a real multi-connection PostgreSQL 17:
 * webhook deliveries, the customer's redirect-back and the reconciler can
 * all arrive at once. The wallet must be credited exactly once.
 * The gateway is SIMULATED (tests/support/fake-payments).
 */
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database } from "@/server/db/types";
import { verifyLedger } from "@/server/services/ledger/verify";
import {
  confirmFunding,
  handlePaymentWebhook,
  reconcilePendingPayments,
  startFunding,
} from "@/server/services/payments/funding-service";
import { FakePaymentProvider, signedWebhook } from "../support/fake-payments";
import { createUser, query, walletBalance } from "../support/money-fixtures";
import { startRealPostgres, type RealPostgres } from "../support/real-postgres";

let pg: RealPostgres;
let db: Database;

beforeAll(async () => {
  pg = await startRealPostgres({ poolSize: 20 });
  db = pg.db;
}, 120_000);

afterAll(async () => {
  await pg?.close();
}, 60_000);

describe("concurrent funding confirmations", () => {
  it("webhooks, redirects and reconciliation racing on 8 payments credit each exactly once", async () => {
    const gateway = new FakePaymentProvider();
    let clock = new Date("2026-11-29T10:00:00Z");
    const d = { db, payments: gateway, now: () => clock };

    const user = await createUser(db, "PAYRACE");
    const refs: string[] = [];
    for (let i = 0; i < 8; i++) {
      const s = await startFunding(d, { userId: user, email: "race@test.invalid", amountKobo: 100_000n, callbackUrl: "https://x.invalid" });
      refs.push(s.reference);
      gateway.settle(s.reference, { status: "SUCCESSFUL", feeKobo: 1_500n });
    }
    clock = new Date(clock.getTime() + 15 * 60_000); // old enough for the reconciler

    const attempts: Promise<unknown>[] = [];
    refs.forEach((reference, i) => {
      const hook = signedWebhook("charge.success", { id: 5_000 + i, reference });
      for (let k = 0; k < 3; k++) attempts.push(handlePaymentWebhook(d, hook.body, hook.signature));
      for (let k = 0; k < 3; k++) attempts.push(confirmFunding(d, reference, { userId: user, source: "customer" }));
    });
    attempts.push(reconcilePendingPayments(d), reconcilePendingPayments(d));

    const results = await Promise.allSettled(attempts);
    const failures = results.filter((r) => r.status === "rejected");
    expect(failures.map((f) => String((f as PromiseRejectedResult).reason))).toEqual([]);

    expect(await walletBalance(db, user)).toBe(800_000n);
    const [row] = await query<{ n: string }>(
      db,
      sql`SELECT count(*)::text AS n FROM ledger_transactions t JOIN payment_transactions p ON p.id = t.payment_transaction_id
          WHERE p.user_id = ${user} AND t.type = 'WALLET_FUNDING'`,
    );
    expect(row!.n).toBe("8");
    const [events] = await query<{ n: string }>(db, sql`SELECT count(*)::text AS n FROM payment_webhook_events`);
    expect(events!.n).toBe("8");
    expect((await verifyLedger(db)).issues).toEqual([]);
  });
});
