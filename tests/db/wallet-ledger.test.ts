/**
 * Wallet and ledger services against real Postgres semantics (PGlite with
 * production migrations). Concurrency is covered in tests/concurrency.
 */
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database } from "@/server/db/types";
import { ApiError } from "@/server/http/response";
import { SYSTEM_ACCOUNTS } from "@/server/services/ledger/accounts";
import { assertBalanced, LedgerValidationError } from "@/server/services/ledger/posting";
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
import { createTestDatabase, type TestDatabase } from "./test-database";

let tdb: TestDatabase;
let db: Database;

async function expectApiError(p: Promise<unknown>, code: string) {
  const err = await p.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err, `expected ${code}`).toBeInstanceOf(ApiError);
  expect((err as ApiError).code).toBe(code);
}

const SYSTEM = { actorType: "SYSTEM" as const };

beforeAll(async () => {
  tdb = await createTestDatabase();
  db = tdb.db as unknown as Database;
});

afterAll(async () => {
  await tdb.client.close();
});

describe("posting rules (in code)", () => {
  const line = (direction: "DEBIT" | "CREDIT", amountKobo: bigint) => ({ accountId: "a", direction, amountKobo });

  it("accepts balanced lines", () => {
    expect(() => assertBalanced([line("DEBIT", 100n), line("CREDIT", 60n), line("CREDIT", 40n)])).not.toThrow();
  });

  it("rejects single, unbalanced, zero and negative lines", () => {
    expect(() => assertBalanced([line("DEBIT", 100n)])).toThrow(LedgerValidationError);
    expect(() => assertBalanced([line("DEBIT", 100n), line("CREDIT", 99n)])).toThrow(/unbalanced/);
    expect(() => assertBalanced([line("DEBIT", 0n), line("CREDIT", 0n)])).toThrow(/positive/);
    expect(() => assertBalanced([line("DEBIT", -5n), line("CREDIT", -5n)])).toThrow(/positive/);
  });
});

describe("system chart of accounts", () => {
  it("is seeded with zero balances", async () => {
    const rows = await query<{ code: string; type: string; b: string }>(
      db,
      sql`SELECT code, type::text, balance_kobo::text AS b FROM ledger_accounts WHERE is_system ORDER BY code`,
    );
    expect(rows).toEqual([
      { code: "system:cost_of_sales", type: "EXPENSE", b: "0" },
      { code: "system:payment_fees", type: "EXPENSE", b: "0" },
      { code: "system:paystack_clearing", type: "ASSET", b: "0" },
      { code: "system:purchase_escrow", type: "LIABILITY", b: "0" },
      { code: "system:sales_revenue", type: "REVENUE", b: "0" },
    ]);
  });
});

describe("wallet funding", () => {
  it("credits a verified payment exactly once", async () => {
    const user = await createUser(db);
    const payment = await createPayment(db, user, 250_000n);

    const first = await creditWalletFromPayment(db, { paymentTransactionId: payment, ...SYSTEM });
    const again = await creditWalletFromPayment(db, { paymentTransactionId: payment, ...SYSTEM });
    expect(first.alreadyPosted).toBe(false);
    expect(again).toEqual({ ledgerTransactionId: first.ledgerTransactionId, alreadyPosted: true });
    expect(await walletBalance(db, user)).toBe(250_000n);
  });

  it("refuses payments that are not verified as successful", async () => {
    const user = await createUser(db);
    for (const status of ["PENDING", "FAILED", "ABANDONED"]) {
      const payment = await createPayment(db, user, 1_000n, status);
      await expectApiError(creditWalletFromPayment(db, { paymentTransactionId: payment, ...SYSTEM }), "CONFLICT");
    }
    expect(await walletBalance(db, user)).toBe(0n);
  });

  it("still credits a frozen wallet (the money was received)", async () => {
    const user = await createUser(db);
    await db.execute(sql`UPDATE wallets SET status = 'FROZEN' WHERE user_id = ${user}`);
    await fund(db, user, 10_000n);
    expect(await walletBalance(db, user)).toBe(10_000n);
  });
});

describe("purchase hold, settlement and reversal", () => {
  it("holds, then settles: revenue, cost and supplier float are recorded", async () => {
    const before = {
      escrow: await balanceByCode(db, SYSTEM_ACCOUNTS.purchaseEscrow),
      revenue: await balanceByCode(db, SYSTEM_ACCOUNTS.salesRevenue),
      cost: await balanceByCode(db, SYSTEM_ACCOUNTS.costOfSales),
    };
    const user = await createUser(db);
    await fund(db, user, 500_000n);
    const order = await createOrder(db, user, 100_000n);

    const hold = await walletOps.hold(db, { orderId: order, actorType: "CUSTOMER", actorUserId: user });
    expect(hold.alreadyPosted).toBe(false);
    expect(await walletBalance(db, user)).toBe(400_000n);
    expect(await balanceByCode(db, SYSTEM_ACCOUNTS.purchaseEscrow)).toBe(before.escrow + 100_000n);

    // Holding again is a no-op.
    expect((await walletOps.hold(db, { orderId: order, ...SYSTEM })).alreadyPosted).toBe(true);
    expect(await walletBalance(db, user)).toBe(400_000n);

    const settle = await walletOps.settle(db, { orderId: order, providerCode: "SUP_TEST", costKobo: 97_000n, ...SYSTEM });
    expect(settle.alreadyPosted).toBe(false);
    expect(await balanceByCode(db, SYSTEM_ACCOUNTS.purchaseEscrow)).toBe(before.escrow);
    expect(await balanceByCode(db, SYSTEM_ACCOUNTS.salesRevenue)).toBe(before.revenue + 100_000n);
    expect(await balanceByCode(db, SYSTEM_ACCOUNTS.costOfSales)).toBe(before.cost + 97_000n);
    expect(await balanceByCode(db, "system:provider_float:SUP_TEST")).toBe(-97_000n);

    expect((await walletOps.settle(db, { orderId: order, providerCode: "SUP_TEST", costKobo: 97_000n, ...SYSTEM })).alreadyPosted).toBe(true);
    await expectApiError(walletOps.reverse(db, { orderId: order, reason: "late failure", ...SYSTEM }), "CONFLICT");
    expect((await postingsFor(db, order)).map((p) => p.type)).toEqual(["PURCHASE_HOLD", "PURCHASE_SETTLEMENT"]);
  });

  it("holds, then reverses: the money goes back to the same wallet, once", async () => {
    const user = await createUser(db);
    await fund(db, user, 300_000n);
    const order = await createOrder(db, user, 120_000n);
    await walletOps.hold(db, { orderId: order, ...SYSTEM });
    expect(await walletBalance(db, user)).toBe(180_000n);

    // A frozen wallet still gets its money back.
    await db.execute(sql`UPDATE wallets SET status = 'FROZEN' WHERE user_id = ${user}`);
    const rev = await walletOps.reverse(db, { orderId: order, reason: "supplier rejected", ...SYSTEM });
    expect(rev.alreadyPosted).toBe(false);
    expect(await walletBalance(db, user)).toBe(300_000n);
    expect((await walletOps.reverse(db, { orderId: order, reason: "retry", ...SYSTEM })).alreadyPosted).toBe(true);
    expect(await walletBalance(db, user)).toBe(300_000n);

    await expectApiError(walletOps.settle(db, { orderId: order, providerCode: "SUP_TEST", costKobo: 1n, ...SYSTEM }), "CONFLICT");
  });

  it("refuses to hold more than the balance, and posts nothing", async () => {
    const user = await createUser(db);
    await fund(db, user, 99_999n);
    const order = await createOrder(db, user, 100_000n);
    await expectApiError(walletOps.hold(db, { orderId: order, ...SYSTEM }), "INSUFFICIENT_FUNDS");
    expect(await walletBalance(db, user)).toBe(99_999n);
    expect(await postingsFor(db, order)).toEqual([]);
  });

  it("refuses to spend from a frozen wallet", async () => {
    const user = await createUser(db);
    await fund(db, user, 100_000n);
    await db.execute(sql`UPDATE wallets SET status = 'FROZEN' WHERE user_id = ${user}`);
    const order = await createOrder(db, user, 1_000n);
    await expectApiError(walletOps.hold(db, { orderId: order, ...SYSTEM }), "WALLET_UNAVAILABLE");
    expect(await walletBalance(db, user)).toBe(100_000n);
  });

  it("cannot settle or reverse without a hold", async () => {
    const user = await createUser(db);
    const order = await createOrder(db, user, 1_000n);
    await expectApiError(walletOps.settle(db, { orderId: order, providerCode: "SUP_TEST", costKobo: 0n, ...SYSTEM }), "CONFLICT");
    await expectApiError(walletOps.reverse(db, { orderId: order, reason: "x", ...SYSTEM }), "CONFLICT");
  });

  it("records a zero-cost settlement without cost lines, and flags a loss", async () => {
    const user = await createUser(db);
    await fund(db, user, 10_000n);
    const free = await createOrder(db, user, 1_000n);
    await walletOps.hold(db, { orderId: free, ...SYSTEM });
    await walletOps.settle(db, { orderId: free, providerCode: "SUP_TEST", costKobo: 0n, ...SYSTEM });
    const [lines] = await query<{ n: string }>(
      db,
      sql`SELECT count(*)::text AS n FROM ledger_entries e JOIN ledger_transactions t ON t.id = e.transaction_id
          WHERE t.order_id = ${free} AND t.type = 'PURCHASE_SETTLEMENT'`,
    );
    expect(lines!.n).toBe("2");

    const lossy = await createOrder(db, user, 1_000n);
    await walletOps.hold(db, { orderId: lossy, ...SYSTEM });
    await walletOps.settle(db, { orderId: lossy, providerCode: "SUP_TEST", costKobo: 1_200n, ...SYSTEM });
    const [meta] = await query<{ loss: boolean }>(
      db,
      sql`SELECT (metadata->>'loss')::boolean AS loss FROM ledger_transactions WHERE order_id = ${lossy} AND type = 'PURCHASE_SETTLEMENT'`,
    );
    expect(meta!.loss).toBe(true);
  });

  it("uses the order's amount and owner, not the caller's", async () => {
    const owner = await createUser(db);
    await fund(db, owner, 5_000n);
    const order = await createOrder(db, owner, 5_000n);
    await walletOps.hold(db, { orderId: order, actorType: "CUSTOMER", actorUserId: await createUser(db) });
    expect(await walletBalance(db, owner)).toBe(0n);
  });
});

describe("ledger verification", () => {
  it("finds no issues after all the activity above", async () => {
    const report = await verifyLedger(db);
    expect(report.issues).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.transactions).toBeGreaterThan(10);
  });

  it("detects a balance changed behind the ledger's back", async () => {
    const user = await createUser(db);
    await fund(db, user, 1_000n);
    // Simulate tampering by a superuser who bypasses the guard trigger.
    await db.execute(sql`ALTER TABLE ledger_accounts DISABLE TRIGGER ledger_accounts_guard`);
    await db.execute(sql`UPDATE ledger_accounts SET balance_kobo = balance_kobo + 1000000 WHERE user_id = ${user}`);
    await db.execute(sql`ALTER TABLE ledger_accounts ENABLE TRIGGER ledger_accounts_guard`);

    const report = await verifyLedger(db);
    expect(report.ok).toBe(false);
    expect(report.issues.map((i) => i.kind).sort()).toEqual(["BALANCE_CACHE_MISMATCH", "LAST_ENTRY_BALANCE_MISMATCH"]);
    expect(report.issues[0]).toMatchObject({ cachedKobo: "1001000", computedKobo: "1000" });
  });
});
