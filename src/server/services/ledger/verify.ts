import "server-only";
import { sql } from "drizzle-orm";
import type { DbExecutor } from "@/server/db/types";
import { SYSTEM_ACCOUNTS } from "./accounts";

/**
 * Independent ledger audit. Recomputes everything from the immutable entries
 * and compares it with the cached balances and business expectations.
 * Read-only; safe to run at any time (e.g. `npm run ledger:verify`, and the
 * reconciliation worker in Phase 8).
 */

export type LedgerIssue =
  | { kind: "BALANCE_CACHE_MISMATCH"; accountId: string; code: string; cachedKobo: string; computedKobo: string }
  | { kind: "LAST_ENTRY_BALANCE_MISMATCH"; accountId: string; code: string; cachedKobo: string; lastBalanceAfterKobo: string }
  | { kind: "SEQUENCE_GAP"; accountId: string; code: string; entries: string; lastEntrySeq: string }
  | { kind: "RUNNING_BALANCE_BREAK"; accountId: string; code: string; accountSeq: string }
  | { kind: "UNBALANCED_TRANSACTION"; transactionId: string; debitsKobo: string; creditsKobo: string }
  | { kind: "GLOBAL_IMBALANCE"; currency: string; debitsKobo: string; creditsKobo: string }
  | { kind: "NEGATIVE_BALANCE"; accountId: string; code: string; balanceKobo: string }
  | { kind: "ESCROW_MISMATCH"; escrowKobo: string; openHoldsKobo: string }
  | { kind: "ORDER_SETTLED_AND_REVERSED"; orderId: string };

export interface LedgerReport {
  ok: boolean;
  checkedAt: string;
  accounts: number;
  transactions: number;
  issues: LedgerIssue[];
}

type Row = Record<string, unknown>;

async function rows<T extends Row>(db: DbExecutor, query: ReturnType<typeof sql>): Promise<T[]> {
  const res = (await db.execute(query)) as unknown as { rows: T[] };
  return res.rows;
}

const str = (v: unknown) => String(v);

export async function verifyLedger(db: DbExecutor, now: Date = new Date()): Promise<LedgerReport> {
  const issues: LedgerIssue[] = [];

  // 1. Cached balance = signed sum of entries (debit-normal for ASSET/EXPENSE).
  for (const r of await rows<{ id: string; code: string; cached: string; computed: string }>(
    db,
    sql`
      SELECT a.id, a.code, a.balance_kobo::text AS cached,
             coalesce(sum(CASE
               WHEN a.type IN ('ASSET','EXPENSE') THEN CASE WHEN e.direction = 'DEBIT' THEN e.amount_kobo ELSE -e.amount_kobo END
               ELSE CASE WHEN e.direction = 'CREDIT' THEN e.amount_kobo ELSE -e.amount_kobo END
             END), 0)::text AS computed
        FROM ledger_accounts a
        LEFT JOIN ledger_entries e ON e.account_id = a.id
       GROUP BY a.id
      HAVING a.balance_kobo <> coalesce(sum(CASE
               WHEN a.type IN ('ASSET','EXPENSE') THEN CASE WHEN e.direction = 'DEBIT' THEN e.amount_kobo ELSE -e.amount_kobo END
               ELSE CASE WHEN e.direction = 'CREDIT' THEN e.amount_kobo ELSE -e.amount_kobo END
             END), 0)`,
  )) {
    issues.push({ kind: "BALANCE_CACHE_MISMATCH", accountId: r.id, code: r.code, cachedKobo: r.cached, computedKobo: r.computed });
  }

  // 2. The newest entry's running balance equals the cached balance.
  //    "Newest" is by account_seq (true posting order), not created_at.
  for (const r of await rows<{ id: string; code: string; cached: string; last: string }>(
    db,
    sql`
      SELECT a.id, a.code, a.balance_kobo::text AS cached, last.balance_after_kobo::text AS last
        FROM ledger_accounts a
        JOIN LATERAL (
          SELECT e.balance_after_kobo FROM ledger_entries e
           WHERE e.account_id = a.id
           ORDER BY e.account_seq DESC LIMIT 1
        ) last ON true
       WHERE last.balance_after_kobo <> a.balance_kobo`,
  )) {
    issues.push({ kind: "LAST_ENTRY_BALANCE_MISMATCH", accountId: r.id, code: r.code, cachedKobo: r.cached, lastBalanceAfterKobo: r.last });
  }

  // 2b. Each account's history is numbered 1..N without gaps, and every
  //     running balance follows from the previous one plus this entry.
  for (const r of await rows<{ id: string; code: string; n: string; last: string }>(
    db,
    sql`
      SELECT a.id, a.code, count(e.id)::text AS n, a.last_entry_seq::text AS last
        FROM ledger_accounts a
        LEFT JOIN ledger_entries e ON e.account_id = a.id
       GROUP BY a.id
      HAVING count(e.id) <> a.last_entry_seq
          OR coalesce(max(e.account_seq), 0) <> a.last_entry_seq
          OR coalesce(min(e.account_seq), 1) <> 1`,
  )) {
    issues.push({ kind: "SEQUENCE_GAP", accountId: r.id, code: r.code, entries: r.n, lastEntrySeq: r.last });
  }
  for (const r of await rows<{ id: string; code: string; seq: string }>(
    db,
    sql`
      SELECT a.id, a.code, x.account_seq::text AS seq
        FROM (
          SELECT e.account_id, e.account_seq, e.balance_after_kobo,
                 lag(e.balance_after_kobo, 1, 0::bigint) OVER (PARTITION BY e.account_id ORDER BY e.account_seq) AS prev,
                 e.direction, e.amount_kobo
            FROM ledger_entries e
        ) x
        JOIN ledger_accounts a ON a.id = x.account_id
       WHERE x.balance_after_kobo <> x.prev + CASE
               WHEN a.type IN ('ASSET','EXPENSE') THEN CASE WHEN x.direction = 'DEBIT' THEN x.amount_kobo ELSE -x.amount_kobo END
               ELSE CASE WHEN x.direction = 'CREDIT' THEN x.amount_kobo ELSE -x.amount_kobo END
             END
       LIMIT 100`,
  )) {
    issues.push({ kind: "RUNNING_BALANCE_BREAK", accountId: r.id, code: r.code, accountSeq: r.seq });
  }

  // 3. Every transaction balances (the database also enforces this at COMMIT).
  for (const r of await rows<{ id: string; d: string; c: string }>(
    db,
    sql`
      SELECT transaction_id AS id,
             sum(amount_kobo) FILTER (WHERE direction = 'DEBIT')::text AS d,
             sum(amount_kobo) FILTER (WHERE direction = 'CREDIT')::text AS c
        FROM ledger_entries GROUP BY transaction_id
      HAVING coalesce(sum(amount_kobo) FILTER (WHERE direction = 'DEBIT'), 0)
          <> coalesce(sum(amount_kobo) FILTER (WHERE direction = 'CREDIT'), 0)`,
  )) {
    issues.push({ kind: "UNBALANCED_TRANSACTION", transactionId: r.id, debitsKobo: str(r.d), creditsKobo: str(r.c) });
  }

  // 4. Whole-ledger debits = credits, per currency.
  for (const r of await rows<{ currency: string; d: string; c: string }>(
    db,
    sql`
      SELECT currency,
             coalesce(sum(amount_kobo) FILTER (WHERE direction = 'DEBIT'), 0)::text AS d,
             coalesce(sum(amount_kobo) FILTER (WHERE direction = 'CREDIT'), 0)::text AS c
        FROM ledger_entries GROUP BY currency`,
  )) {
    if (r.d !== r.c) issues.push({ kind: "GLOBAL_IMBALANCE", currency: r.currency, debitsKobo: r.d, creditsKobo: r.c });
  }

  // 5. Accounts that must not be negative.
  for (const r of await rows<{ id: string; code: string; b: string }>(
    db,
    sql`SELECT id, code, balance_kobo::text AS b FROM ledger_accounts WHERE NOT allow_negative AND balance_kobo < 0`,
  )) {
    issues.push({ kind: "NEGATIVE_BALANCE", accountId: r.id, code: r.code, balanceKobo: r.b });
  }

  // 6. Escrow holds exactly the open holds (held, neither settled nor reversed).
  const [escrow] = await rows<{ escrow: string; open: string }>(
    db,
    sql`
      SELECT (SELECT balance_kobo FROM ledger_accounts WHERE code = ${SYSTEM_ACCOUNTS.purchaseEscrow})::text AS escrow,
             coalesce((
               SELECT sum(e.amount_kobo)
                 FROM ledger_transactions h
                 JOIN ledger_entries e ON e.transaction_id = h.id AND e.direction = 'CREDIT'
                 JOIN ledger_accounts a ON a.id = e.account_id AND a.code = ${SYSTEM_ACCOUNTS.purchaseEscrow}
                WHERE h.type = 'PURCHASE_HOLD'
                  AND NOT EXISTS (
                    SELECT 1 FROM ledger_transactions x
                     WHERE x.order_id = h.order_id AND x.type IN ('PURCHASE_SETTLEMENT','PURCHASE_REVERSAL'))
             ), 0)::text AS open`,
  );
  if (escrow && escrow.escrow !== "null" && escrow.escrow !== escrow.open) {
    issues.push({ kind: "ESCROW_MISMATCH", escrowKobo: escrow.escrow, openHoldsKobo: escrow.open });
  }

  // 7. No order is both settled and reversed.
  for (const r of await rows<{ order_id: string }>(
    db,
    sql`
      SELECT order_id FROM ledger_transactions
       WHERE order_id IS NOT NULL AND type IN ('PURCHASE_SETTLEMENT','PURCHASE_REVERSAL')
       GROUP BY order_id HAVING count(DISTINCT type) > 1`,
  )) {
    issues.push({ kind: "ORDER_SETTLED_AND_REVERSED", orderId: r.order_id });
  }

  const [counts] = await rows<{ a: string; t: string }>(
    db,
    sql`SELECT (SELECT count(*) FROM ledger_accounts)::text AS a, (SELECT count(*) FROM ledger_transactions)::text AS t`,
  );

  return {
    ok: issues.length === 0,
    checkedAt: now.toISOString(),
    accounts: Number(counts?.a ?? 0),
    transactions: Number(counts?.t ?? 0),
    issues,
  };
}
