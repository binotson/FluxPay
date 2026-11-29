import { sql } from "drizzle-orm";
import {
  check,
  index,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import {
  actorType,
  createdAt,
  entryDirection,
  id,
  kobo,
  ledgerTransactionType,
  tstz,
} from "./_shared";
import { users } from "./identity";
import { orders, refunds } from "./orders";
import { paymentTransactions } from "./payments";
import { ledgerAccounts } from "./wallets";

/**
 * A balanced journal entry. Immutable once inserted.
 * Balance (Σ debit = Σ credit, ≥ 2 entries) is enforced by a deferred
 * constraint trigger at COMMIT (migration 0001).
 */
export const ledgerTransactions = pgTable(
  "ledger_transactions",
  {
    id: id(),
    /** Unique financial reference, e.g. "FUND:<paymentRef>". */
    reference: text("reference").notNull(),
    type: ledgerTransactionType("type").notNull(),
    description: text("description").notNull(),
    orderId: uuid("order_id").references(() => orders.id, { onDelete: "restrict" }),
    paymentTransactionId: uuid("payment_transaction_id").references(() => paymentTransactions.id, {
      onDelete: "restrict",
    }),
    refundId: uuid("refund_id").references(() => refunds.id, { onDelete: "restrict" }),
    /** Set on compensating transactions: the transaction being reversed. */
    reversesTransactionId: uuid("reverses_transaction_id").references((): AnyPgColumn => ledgerTransactions.id, {
      onDelete: "restrict",
    }),
    actorType: actorType("actor_type").notNull(),
    actorUserId: uuid("actor_user_id").references(() => users.id, { onDelete: "restrict" }),
    metadata: jsonb("metadata"),
    postedAt: tstz("posted_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("ledger_transactions_reference_uq").on(t.reference),
    // A payment can fund a wallet at most once.
    uniqueIndex("ledger_transactions_funding_once_uq")
      .on(t.paymentTransactionId)
      .where(sql`${t.type} = 'WALLET_FUNDING'`),
    // An order can be held, settled and reversed at most once each.
    uniqueIndex("ledger_transactions_order_type_uq")
      .on(t.orderId, t.type)
      .where(sql`${t.orderId} IS NOT NULL AND ${t.type} IN ('PURCHASE_HOLD','PURCHASE_SETTLEMENT','PURCHASE_REVERSAL')`),
    uniqueIndex("ledger_transactions_refund_uq")
      .on(t.refundId)
      .where(sql`${t.refundId} IS NOT NULL`),
    uniqueIndex("ledger_transactions_reverses_uq")
      .on(t.reversesTransactionId)
      .where(sql`${t.reversesTransactionId} IS NOT NULL`),
    index("ledger_transactions_order_idx").on(t.orderId),
    index("ledger_transactions_posted_idx").on(t.postedAt),
  ],
);

/** A single debit or credit line. Immutable once inserted. */
export const ledgerEntries = pgTable(
  "ledger_entries",
  {
    id: id(),
    transactionId: uuid("transaction_id")
      .notNull()
      .references(() => ledgerTransactions.id, { onDelete: "restrict" }),
    accountId: uuid("account_id")
      .notNull()
      .references(() => ledgerAccounts.id, { onDelete: "restrict" }),
    direction: entryDirection("direction").notNull(),
    amountKobo: kobo("amount_kobo").notNull(),
    currency: text("currency").notNull(),
    /** Account balance after this entry — set by trigger, not by the app. */
    balanceAfterKobo: kobo("balance_after_kobo").notNull().default(sql`0`),
    /**
     * Position of this entry in its account's history (1, 2, 3, …), assigned
     * by trigger while the account row is locked. This, not created_at, is the
     * true posting order: under concurrency a transaction can start first but
     * post last.
     */
    accountSeq: kobo("account_seq").notNull().default(sql`0`),
    createdAt: createdAt(),
  },
  (t) => [
    index("ledger_entries_transaction_idx").on(t.transactionId),
    index("ledger_entries_account_idx").on(t.accountId, t.createdAt),
    uniqueIndex("ledger_entries_account_seq_uq").on(t.accountId, t.accountSeq),
    check("ledger_entries_amount_ck", sql`${t.amountKobo} > 0`),
  ],
);
