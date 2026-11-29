import { sql } from "drizzle-orm";
import { bigint, boolean, check, index, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { id, kobo, ledgerAccountType, timestamps, walletStatus } from "./_shared";
import { users } from "./identity";

/**
 * Chart of accounts for the double-entry ledger.
 *
 * `balance_kobo` is a cache maintained ONLY by the ledger_entries trigger
 * (see migration 0001). Direct updates are rejected by a guard trigger.
 * Sign convention: positive = balance on the account's normal side
 * (debit-normal for ASSET/EXPENSE, credit-normal for LIABILITY/EQUITY/REVENUE).
 */
export const ledgerAccounts = pgTable(
  "ledger_accounts",
  {
    id: id(),
    /** e.g. "system:purchase_escrow" or "customer_wallet:<userId>". */
    code: text("code").notNull(),
    name: text("name").notNull(),
    type: ledgerAccountType("type").notNull(),
    currency: text("currency").notNull().default("NGN"),
    userId: uuid("user_id").references(() => users.id, { onDelete: "restrict" }),
    isSystem: boolean("is_system").notNull().default(false),
    allowNegative: boolean("allow_negative").notNull().default(false),
    balanceKobo: kobo("balance_kobo").notNull().default(sql`0`),
    /** Sequence number of the latest entry, maintained by the same trigger as the balance. */
    lastEntrySeq: bigint("last_entry_seq", { mode: "bigint" }).notNull().default(sql`0`),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("ledger_accounts_code_uq").on(t.code),
    index("ledger_accounts_user_idx").on(t.userId),
    check("ledger_accounts_non_negative_ck", sql`${t.allowNegative} OR ${t.balanceKobo} >= 0`),
    check("ledger_accounts_currency_ck", sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check(
      "ledger_accounts_owner_ck",
      sql`(${t.isSystem} AND ${t.userId} IS NULL) OR (NOT ${t.isSystem} AND ${t.userId} IS NOT NULL)`,
    ),
  ],
);

/**
 * Customer wallet. Holds no balance of its own: the spendable balance is the
 * linked ledger account's balance, which can only change via ledger postings.
 */
export const wallets = pgTable(
  "wallets",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    ledgerAccountId: uuid("ledger_account_id")
      .notNull()
      .references(() => ledgerAccounts.id, { onDelete: "restrict" }),
    currency: text("currency").notNull().default("NGN"),
    status: walletStatus("status").notNull().default("ACTIVE"),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("wallets_user_currency_uq").on(t.userId, t.currency),
    uniqueIndex("wallets_ledger_account_uq").on(t.ledgerAccountId),
    check("wallets_currency_ck", sql`${t.currency} ~ '^[A-Z]{3}$'`),
  ],
);
