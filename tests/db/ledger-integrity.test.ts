import type { PGlite, Transaction } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { classifyDbError } from "@/server/db/errors";
import { createTestDatabase, type TestDatabase } from "./test-database";

/**
 * Database-level financial guarantees. These run against real Postgres
 * semantics (PGlite) with the production migrations applied.
 *
 * TEST FIXTURES ONLY — never seeded into any real database.
 */

let tdb: TestDatabase;
let pg: PGlite;

let seq = 0;
async function createUser(): Promise<string> {
  seq += 1;
  const res = await pg.query<{ id: string }>(
    `INSERT INTO users (firebase_uid, email, referral_code)
     VALUES ($1, $2, $3) RETURNING id`,
    [`test-uid-${seq}`, `fixture${seq}@test.invalid`, `TESTREF${String(seq).padStart(3, "0")}`],
  );
  return res.rows[0]!.id;
}

async function createSystemAccount(code: string, type: string, allowNegative = false) {
  // Core system accounts are seeded by migration 0003; reuse them.
  const existing = await pg.query<{ id: string }>(`SELECT id FROM ledger_accounts WHERE code = $1`, [code]);
  if (existing.rows[0]) return existing.rows[0].id;
  const res = await pg.query<{ id: string }>(
    `INSERT INTO ledger_accounts (code, name, type, is_system, allow_negative)
     VALUES ($1, $1, $2, true, $3) RETURNING id`,
    [code, type, allowNegative],
  );
  return res.rows[0]!.id;
}

async function createWallet(userId: string) {
  const acc = await pg.query<{ id: string }>(
    `INSERT INTO ledger_accounts (code, name, type, user_id)
     VALUES ($1, 'Customer wallet', 'LIABILITY', $2) RETURNING id`,
    [`customer_wallet:${userId}`, userId],
  );
  const accountId = acc.rows[0]!.id;
  const w = await pg.query<{ id: string }>(
    `INSERT INTO wallets (user_id, ledger_account_id) VALUES ($1, $2) RETURNING id`,
    [userId, accountId],
  );
  return { walletId: w.rows[0]!.id, accountId };
}

type Line = { account: string; direction: "DEBIT" | "CREDIT"; amount: bigint; currency?: string };

async function insertTxn(tx: PGlite | Transaction, ref: string, type: string, extra: Record<string, string> = {}) {
  const cols = ["reference", "type", "description", "actor_type", ...Object.keys(extra)];
  const vals = [ref, type, `fixture ${ref}`, "SYSTEM", ...Object.values(extra)];
  const placeholders = vals.map((_, i) => `$${i + 1}`).join(", ");
  const res = await tx.query<{ id: string }>(
    `INSERT INTO ledger_transactions (${cols.join(", ")}) VALUES (${placeholders}) RETURNING id`,
    vals,
  );
  return res.rows[0]!.id;
}

async function post(ref: string, type: string, lines: Line[], extra: Record<string, string> = {}) {
  return pg.transaction(async (tx) => {
    const txnId = await insertTxn(tx, ref, type, extra);
    for (const l of lines) {
      await tx.query(
        `INSERT INTO ledger_entries (transaction_id, account_id, direction, amount_kobo, currency)
         VALUES ($1, $2, $3, $4, $5)`,
        [txnId, l.account, l.direction, l.amount.toString(), l.currency ?? "NGN"],
      );
    }
    return txnId;
  });
}

async function balanceOf(accountId: string): Promise<bigint> {
  const res = await pg.query<{ balance_kobo: string | bigint }>(
    `SELECT balance_kobo FROM ledger_accounts WHERE id = $1`,
    [accountId],
  );
  return BigInt(res.rows[0]!.balance_kobo);
}

async function expectDbError(promise: Promise<unknown>, code: string) {
  const err = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err, `expected database error ${code}`).toBeDefined();
  expect(classifyDbError(err)?.code).toBe(code);
}

let clearing: string;
let escrow: string;
let userId: string;
let wallet: { walletId: string; accountId: string };
let refN = 0;
const nextRef = () => `FIXTURE-${++refN}`;

beforeAll(async () => {
  tdb = await createTestDatabase();
  pg = tdb.client;
  clearing = await createSystemAccount("system:paystack_clearing", "ASSET");
  escrow = await createSystemAccount("system:purchase_escrow", "LIABILITY");
});

afterAll(async () => {
  await pg.close();
});

beforeEach(async () => {
  userId = await createUser();
  wallet = await createWallet(userId);
});

describe("migrations", () => {
  it("creates every table in the schema", async () => {
    const res = await pg.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM information_schema.tables
       WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`,
    );
    expect(res.rows[0]!.n).toBe(46);
  });
});

describe("users", () => {
  it("defaults new users to CUSTOMER", async () => {
    const res = await pg.query<{ role: string }>(`SELECT role FROM users WHERE id = $1`, [userId]);
    expect(res.rows[0]!.role).toBe("CUSTOMER");
  });

  it("enforces unique Firebase UIDs", async () => {
    await expectDbError(
      pg.query(`INSERT INTO users (firebase_uid, referral_code) VALUES ('test-uid-1', 'DUPUID01')`),
      "UNIQUE_VIOLATION",
    );
  });

  it("treats emails case-insensitively for uniqueness", async () => {
    await expectDbError(
      pg.query(
        `INSERT INTO users (firebase_uid, email, referral_code) VALUES ('other-uid', 'FIXTURE1@TEST.INVALID', 'DUPMAIL1')`,
      ),
      "UNIQUE_VIOLATION",
    );
  });
});

describe("ledger postings", () => {
  it("updates balance caches and stamps balance_after", async () => {
    const txnId = await post(nextRef(), "WALLET_FUNDING", [
      { account: clearing, direction: "DEBIT", amount: 500_000n },
      { account: wallet.accountId, direction: "CREDIT", amount: 500_000n },
    ]);
    expect(await balanceOf(wallet.accountId)).toBe(500_000n);

    const entry = await pg.query<{ balance_after_kobo: string | bigint }>(
      `SELECT balance_after_kobo FROM ledger_entries WHERE transaction_id = $1 AND account_id = $2`,
      [txnId, wallet.accountId],
    );
    expect(BigInt(entry.rows[0]!.balance_after_kobo)).toBe(500_000n);
  });

  it("moves funds wallet → escrow on purchase hold", async () => {
    await post(nextRef(), "WALLET_FUNDING", [
      { account: clearing, direction: "DEBIT", amount: 100_000n },
      { account: wallet.accountId, direction: "CREDIT", amount: 100_000n },
    ]);
    const escrowBefore = await balanceOf(escrow);
    await post(nextRef(), "PURCHASE_HOLD", [
      { account: wallet.accountId, direction: "DEBIT", amount: 30_000n },
      { account: escrow, direction: "CREDIT", amount: 30_000n },
    ]);
    expect(await balanceOf(wallet.accountId)).toBe(70_000n);
    expect((await balanceOf(escrow)) - escrowBefore).toBe(30_000n);
  });

  it("rejects an unbalanced transaction at commit and rolls everything back", async () => {
    await expectDbError(
      post(nextRef(), "ADJUSTMENT", [
        { account: clearing, direction: "DEBIT", amount: 1_000n },
        { account: wallet.accountId, direction: "CREDIT", amount: 999n },
      ]),
      "LEDGER_UNBALANCED",
    );
    expect(await balanceOf(wallet.accountId)).toBe(0n);
  });

  it("rejects a single-entry transaction", async () => {
    await expectDbError(
      post(nextRef(), "ADJUSTMENT", [{ account: wallet.accountId, direction: "CREDIT", amount: 1_000n }]),
      "LEDGER_UNBALANCED",
    );
  });

  it("rejects a transaction with no entries", async () => {
    const ref = nextRef();
    await expectDbError(
      pg.transaction(async (tx) => {
        await insertTxn(tx, ref, "ADJUSTMENT");
      }),
      "LEDGER_UNBALANCED",
    );
  });

  it("prevents a customer wallet going negative (insufficient funds)", async () => {
    await post(nextRef(), "WALLET_FUNDING", [
      { account: clearing, direction: "DEBIT", amount: 10_000n },
      { account: wallet.accountId, direction: "CREDIT", amount: 10_000n },
    ]);
    await expectDbError(
      post(nextRef(), "PURCHASE_HOLD", [
        { account: wallet.accountId, direction: "DEBIT", amount: 10_001n },
        { account: escrow, direction: "CREDIT", amount: 10_001n },
      ]),
      "INSUFFICIENT_FUNDS",
    );
    expect(await balanceOf(wallet.accountId)).toBe(10_000n);
  });

  it("rejects zero and negative entry amounts", async () => {
    await expect(
      post(nextRef(), "ADJUSTMENT", [
        { account: clearing, direction: "DEBIT", amount: 0n },
        { account: wallet.accountId, direction: "CREDIT", amount: 0n },
      ]),
    ).rejects.toThrow();
    await expect(
      post(nextRef(), "ADJUSTMENT", [
        { account: clearing, direction: "DEBIT", amount: -5n },
        { account: wallet.accountId, direction: "CREDIT", amount: -5n },
      ]),
    ).rejects.toThrow();
  });

  it("rejects entries in a currency different from the account", async () => {
    await expectDbError(
      post(nextRef(), "ADJUSTMENT", [
        { account: clearing, direction: "DEBIT", amount: 100n, currency: "USD" },
        { account: wallet.accountId, direction: "CREDIT", amount: 100n, currency: "USD" },
      ]),
      "LEDGER_CURRENCY_MISMATCH",
    );
  });

  it("rejects duplicate financial references", async () => {
    const ref = nextRef();
    const lines: Line[] = [
      { account: clearing, direction: "DEBIT", amount: 100n },
      { account: wallet.accountId, direction: "CREDIT", amount: 100n },
    ];
    await post(ref, "ADJUSTMENT", lines);
    await expectDbError(post(ref, "ADJUSTMENT", lines), "UNIQUE_VIOLATION");
    expect(await balanceOf(wallet.accountId)).toBe(100n);
  });
});

describe("ledger immutability", () => {
  it("blocks UPDATE and DELETE of entries and transactions", async () => {
    const txnId = await post(nextRef(), "WALLET_FUNDING", [
      { account: clearing, direction: "DEBIT", amount: 1_000n },
      { account: wallet.accountId, direction: "CREDIT", amount: 1_000n },
    ]);
    await expectDbError(
      pg.query(`UPDATE ledger_entries SET amount_kobo = 1 WHERE transaction_id = $1`, [txnId]),
      "APPEND_ONLY_VIOLATION",
    );
    await expectDbError(
      pg.query(`DELETE FROM ledger_entries WHERE transaction_id = $1`, [txnId]),
      "APPEND_ONLY_VIOLATION",
    );
    await expectDbError(
      pg.query(`UPDATE ledger_transactions SET description = 'x' WHERE id = $1`, [txnId]),
      "APPEND_ONLY_VIOLATION",
    );
    await expectDbError(pg.query(`TRUNCATE ledger_entries CASCADE`), "APPEND_ONLY_VIOLATION");
  });

  it("blocks direct edits to an account balance", async () => {
    await expectDbError(
      pg.query(`UPDATE ledger_accounts SET balance_kobo = 99999999 WHERE id = $1`, [wallet.accountId]),
      "LEDGER_DIRECT_BALANCE_CHANGE",
    );
  });

  it("blocks creating an account with a non-zero balance", async () => {
    const otherUser = await createUser();
    await expectDbError(
      pg.query(
        `INSERT INTO ledger_accounts (code, name, type, user_id, balance_kobo)
         VALUES ('customer_wallet:forged', 'x', 'LIABILITY', $1, 100000)`,
        [otherUser],
      ),
      "LEDGER_DIRECT_BALANCE_CHANGE",
    );
  });

  it("supports corrections only through compensating transactions", async () => {
    const original = await post(nextRef(), "ADJUSTMENT", [
      { account: clearing, direction: "DEBIT", amount: 2_500n },
      { account: wallet.accountId, direction: "CREDIT", amount: 2_500n },
    ]);
    const lines: Line[] = [
      { account: wallet.accountId, direction: "DEBIT", amount: 2_500n },
      { account: clearing, direction: "CREDIT", amount: 2_500n },
    ];
    await post(nextRef(), "ADJUSTMENT", lines, { reverses_transaction_id: original });
    expect(await balanceOf(wallet.accountId)).toBe(0n);
    // The same transaction cannot be reversed twice.
    await expectDbError(
      post(nextRef(), "ADJUSTMENT", lines, { reverses_transaction_id: original }),
      "UNIQUE_VIOLATION",
    );
  });
});

describe("exactly-once rules", () => {
  async function createPayment(): Promise<string> {
    const res = await pg.query<{ id: string }>(
      `INSERT INTO payment_transactions (user_id, wallet_id, provider, environment, reference, amount_kobo)
       VALUES ($1, $2, 'PAYSTACK', 'TEST', $3, 50000) RETURNING id`,
      [userId, wallet.walletId, nextRef()],
    );
    return res.rows[0]!.id;
  }

  it("credits a wallet at most once per payment", async () => {
    const paymentId = await createPayment();
    const lines: Line[] = [
      { account: clearing, direction: "DEBIT", amount: 50_000n },
      { account: wallet.accountId, direction: "CREDIT", amount: 50_000n },
    ];
    await post(nextRef(), "WALLET_FUNDING", lines, { payment_transaction_id: paymentId });
    await expectDbError(
      post(nextRef(), "WALLET_FUNDING", lines, { payment_transaction_id: paymentId }),
      "UNIQUE_VIOLATION",
    );
    expect(await balanceOf(wallet.accountId)).toBe(50_000n);
  });

  it("deduplicates payment webhooks by provider + dedupe key", async () => {
    const insert = () =>
      pg.query(
        `INSERT INTO payment_webhook_events (provider, dedupe_key, event_type, signature_valid, payload)
         VALUES ('PAYSTACK', 'charge.success:123456', 'charge.success', true, '{}'::jsonb)`,
      );
    await insert();
    await expectDbError(insert(), "UNIQUE_VIOLATION");
  });
});

describe("wallet guard", () => {
  it("rejects a wallet linked to a system account", async () => {
    const otherUser = await createUser();
    await expectDbError(
      pg.query(`INSERT INTO wallets (user_id, ledger_account_id) VALUES ($1, $2)`, [otherUser, escrow]),
      "WALLET_ACCOUNT_INVALID",
    );
  });

  it("rejects a wallet linked to another user's account", async () => {
    const otherUser = await createUser();
    await expectDbError(
      pg.query(`INSERT INTO wallets (user_id, ledger_account_id, currency) VALUES ($1, $2, 'NGN')`, [
        otherUser,
        wallet.accountId,
      ]),
      "WALLET_ACCOUNT_INVALID",
    );
  });

  it("rejects re-pointing a wallet to another account", async () => {
    const other = await createUser();
    const otherWallet = await createWallet(other);
    await expectDbError(
      pg.query(`UPDATE wallets SET ledger_account_id = $1 WHERE id = $2`, [
        otherWallet.accountId,
        wallet.walletId,
      ]),
      "WALLET_ACCOUNT_INVALID",
    );
  });
});
