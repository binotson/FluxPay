/**
 * Wallet and ledger under real concurrency: a multi-connection PostgreSQL 17
 * (embedded locally, or a Neon test branch via TEST_DATABASE_URL), with
 * production migrations. Every scenario fires many operations at once
 * through a 20-connection pool and then checks the money adds up.
 */
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database } from "@/server/db/types";
import { ApiError } from "@/server/http/response";
import { SYSTEM_ACCOUNTS } from "@/server/services/ledger/accounts";
import { verifyLedger } from "@/server/services/ledger/verify";
import { creditWalletFromPayment, walletOps } from "@/server/services/wallet/wallet-service";
import {
  balanceByCode,
  createOrder,
  createPayment,
  createUser,
  fund,
  postingsFor,
  query,
  walletBalance,
} from "../support/money-fixtures";
import { startRealPostgres, type RealPostgres } from "../support/real-postgres";

let pg: RealPostgres;
let db: Database;
const SYSTEM = { actorType: "SYSTEM" as const };

function outcome(results: PromiseSettledResult<unknown>[]) {
  const codes = results.map((r) =>
    r.status === "fulfilled" ? "OK" : r.reason instanceof ApiError ? r.reason.code : `UNEXPECTED:${String(r.reason)}`,
  );
  return {
    ok: codes.filter((c) => c === "OK").length,
    codes,
    unexpected: codes.filter((c) => c.startsWith("UNEXPECTED")),
  };
}

async function expectLedgerHealthy() {
  const report = await verifyLedger(db);
  expect(report.issues).toEqual([]);
}

beforeAll(async () => {
  pg = await startRealPostgres({ poolSize: 20 });
  db = pg.db;
}, 120_000);

afterAll(async () => {
  await pg?.close();
}, 60_000);

describe("real PostgreSQL", () => {
  it("is a multi-connection server, not a simulation", async () => {
    const [row] = await query<{ v: string }>(db, sql`SELECT current_setting('server_version_num') AS v`);
    expect(Number(row!.v)).toBeGreaterThanOrEqual(170000);
    // While one connection is busy, another sees it running: real concurrency
    // (not a single connection serialising queries).
    // pool.query starts immediately (drizzle queries are lazy until awaited).
    const sleeper = pg.pool.query("SELECT pg_sleep(1.5) /* fluxpay-concurrency-probe */");
    let seen = 0;
    for (let i = 0; i < 20 && seen === 0; i++) {
      await new Promise((r) => setTimeout(r, 50));
      const [row] = await query<{ n: number }>(
        db,
        sql`SELECT count(*)::int AS n FROM pg_stat_activity
            WHERE state = 'active' AND query LIKE '%fluxpay-concurrency-probe%' AND pid <> pg_backend_pid()`,
      );
      seen = row!.n;
    }
    await sleeper;
    expect(seen).toBe(1);
  });
});

describe("double spending", () => {
  it("20 simultaneous ₦1,000 purchases against ₦7,500: exactly 7 succeed", async () => {
    const user = await createUser(db, "SPEND");
    await fund(db, user, 750_000n);
    const orders = await Promise.all(Array.from({ length: 20 }, () => createOrder(db, user, 100_000n)));
    const escrowBefore = await balanceByCode(db, SYSTEM_ACCOUNTS.purchaseEscrow);

    const results = await Promise.allSettled(orders.map((orderId) => walletOps.hold(db, { orderId, ...SYSTEM })));
    const o = outcome(results);

    expect(o.unexpected).toEqual([]);
    expect(o.ok).toBe(7);
    expect(o.codes.filter((c) => c === "INSUFFICIENT_FUNDS")).toHaveLength(13);
    expect(await walletBalance(db, user)).toBe(50_000n);
    expect(await balanceByCode(db, SYSTEM_ACCOUNTS.purchaseEscrow)).toBe(escrowBefore + 700_000n);
    await expectLedgerHealthy();
  });

  it("the same order held 10 times at once is charged once", async () => {
    const user = await createUser(db, "DUPHOLD");
    await fund(db, user, 100_000n);
    const order = await createOrder(db, user, 60_000n);

    const results = await Promise.allSettled(Array.from({ length: 10 }, () => walletOps.hold(db, { orderId: order, ...SYSTEM })));
    const fulfilled = results.filter((r) => r.status === "fulfilled").map((r) => r.value);
    expect(fulfilled).toHaveLength(10);
    expect(fulfilled.filter((r) => !r.alreadyPosted)).toHaveLength(1);
    expect(new Set(fulfilled.map((r) => r.ledgerTransactionId)).size).toBe(1);
    expect(await walletBalance(db, user)).toBe(40_000n);
    await expectLedgerHealthy();
  });
});

describe("exactly-once funding", () => {
  it("one payment credited from 10 places at once (webhook + redirect + retries) is credited once", async () => {
    const user = await createUser(db, "FUND");
    const payment = await createPayment(db, user, 1_234_500n);

    const results = await Promise.allSettled(
      Array.from({ length: 10 }, () => creditWalletFromPayment(db, { paymentTransactionId: payment, ...SYSTEM })),
    );
    const values = results.map((r) => {
      if (r.status === "rejected") throw r.reason;
      return r.value;
    });
    expect(values.filter((v) => !v.alreadyPosted)).toHaveLength(1);
    expect(await walletBalance(db, user)).toBe(1_234_500n);
    await expectLedgerHealthy();
  });
});

describe("settle versus reverse races", () => {
  it("each order ends either settled or reversed, never both", async () => {
    const user = await createUser(db, "RACE");
    await fund(db, user, 2_000_000n);
    const orders = await Promise.all(Array.from({ length: 12 }, () => createOrder(db, user, 50_000n)));
    for (const orderId of orders) await walletOps.hold(db, { orderId, ...SYSTEM });

    // For every order, fire settle and reverse (twice each) simultaneously.
    const attempts = orders.flatMap((orderId) => [
      walletOps.settle(db, { orderId, providerCode: "SUP_RACE", costKobo: 48_000n, ...SYSTEM }),
      walletOps.reverse(db, { orderId, reason: "race", ...SYSTEM }),
      walletOps.settle(db, { orderId, providerCode: "SUP_RACE", costKobo: 48_000n, ...SYSTEM }),
      walletOps.reverse(db, { orderId, reason: "race", ...SYSTEM }),
    ]);
    const o = outcome(await Promise.allSettled(attempts));
    expect(o.unexpected).toEqual([]);

    let settled = 0;
    for (const orderId of orders) {
      const types = (await postingsFor(db, orderId)).map((p) => p.type);
      expect(types[0]).toBe("PURCHASE_HOLD");
      expect(types).toHaveLength(2);
      expect(["PURCHASE_SETTLEMENT", "PURCHASE_REVERSAL"]).toContain(types[1]);
      if (types[1] === "PURCHASE_SETTLEMENT") settled += 1;
    }
    // Reversed orders returned their money; settled ones did not.
    expect(await walletBalance(db, user)).toBe(2_000_000n - BigInt(settled) * 50_000n);
    await expectLedgerHealthy();
  });
});

describe("mixed workload", () => {
  it("hundreds of interleaved fundings, holds, settlements and reversals keep every invariant", async () => {
    const users = await Promise.all(Array.from({ length: 6 }, (_, i) => createUser(db, `MIX${i}`)));
    const startBalances = new Map<string, bigint>();
    for (const u of users) {
      await fund(db, u, 300_000n);
      startBalances.set(u, 300_000n);
    }

    // Deterministic pseudo-random plan so failures are reproducible.
    let seed = 42;
    const rnd = (n: number) => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed % n;
    };

    const ordersByUser = new Map<string, string[]>(users.map((u) => [u, []]));
    const fundedExtra = new Map<string, bigint>(users.map((u) => [u, 0n]));

    for (let round = 0; round < 5; round++) {
      const ops: Promise<unknown>[] = [];
      for (let i = 0; i < 40; i++) {
        const u = users[rnd(users.length)]!;
        const kind = rnd(10);
        if (kind < 2) {
          const amount = BigInt(1 + rnd(50)) * 1_000n;
          fundedExtra.set(u, fundedExtra.get(u)! + amount);
          ops.push(fund(db, u, amount));
        } else if (kind < 6) {
          ops.push(
            createOrder(db, u, BigInt(1 + rnd(80)) * 1_000n).then((orderId) => {
              ordersByUser.get(u)!.push(orderId);
              return walletOps.hold(db, { orderId, ...SYSTEM });
            }),
          );
        } else {
          const list = ordersByUser.get(u)!;
          const orderId = list[rnd(Math.max(list.length, 1))];
          if (!orderId) continue;
          ops.push(
            kind < 8
              ? walletOps.settle(db, { orderId, providerCode: "SUP_MIX", costKobo: BigInt(rnd(900)) * 10n, ...SYSTEM })
              : walletOps.reverse(db, { orderId, reason: "mixed", ...SYSTEM }),
          );
        }
      }
      const o = outcome(await Promise.allSettled(ops));
      // Business refusals are expected; anything else (deadlock, constraint leak) is a bug.
      expect(o.unexpected).toEqual([]);
      for (const c of o.codes) expect(["OK", "INSUFFICIENT_FUNDS", "CONFLICT"]).toContain(c);
    }

    // Per user: balance = funded − held (not reversed). Never negative.
    for (const u of users) {
      const [row] = await query<{ held: string; reversed: string }>(
        db,
        sql`
          SELECT coalesce(sum(e.amount_kobo) FILTER (WHERE t.type = 'PURCHASE_HOLD' AND e.direction = 'DEBIT'), 0)::text AS held,
                 coalesce(sum(e.amount_kobo) FILTER (WHERE t.type = 'PURCHASE_REVERSAL' AND e.direction = 'CREDIT'), 0)::text AS reversed
            FROM ledger_entries e
            JOIN ledger_transactions t ON t.id = e.transaction_id
            JOIN wallets w ON w.ledger_account_id = e.account_id
           WHERE w.user_id = ${u}`,
      );
      const expected = startBalances.get(u)! + fundedExtra.get(u)! - BigInt(row!.held) + BigInt(row!.reversed);
      const actual = await walletBalance(db, u);
      expect(actual).toBe(expected);
      expect(actual >= 0n).toBe(true);
    }
    await expectLedgerHealthy();
  });
});
