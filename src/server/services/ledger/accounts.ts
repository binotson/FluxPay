import "server-only";
import { eq, sql } from "drizzle-orm";
import { ledgerAccounts } from "@/server/db/schema";
import type { DbExecutor } from "@/server/db/types";

/**
 * System chart of accounts (seeded by migration 0003, NGN).
 * Customer wallet accounts are `customer_wallet:<userId>` (created at sign-up).
 */
export const SYSTEM_ACCOUNTS = {
  paystackClearing: "system:paystack_clearing",
  purchaseEscrow: "system:purchase_escrow",
  salesRevenue: "system:sales_revenue",
  costOfSales: "system:cost_of_sales",
  paymentFees: "system:payment_fees",
} as const;

export type SystemAccountKey = keyof typeof SYSTEM_ACCOUNTS;

export function providerFloatCode(providerCode: string): string {
  if (!/^[A-Z0-9_]{2,32}$/.test(providerCode)) throw new Error(`invalid provider code: ${providerCode}`);
  return `system:provider_float:${providerCode}`;
}

export async function getAccountIdByCode(db: DbExecutor, code: string): Promise<string> {
  const [row] = await db.select({ id: ledgerAccounts.id }).from(ledgerAccounts).where(eq(ledgerAccounts.code, code));
  if (!row) throw new Error(`ledger account ${code} is missing; run the database migrations`);
  return row.id;
}

export function getSystemAccountId(db: DbExecutor, key: SystemAccountKey): Promise<string> {
  return getAccountIdByCode(db, SYSTEM_ACCOUNTS[key]);
}

/**
 * Supplier float account (ASSET, may go negative: see migration 0003).
 * Created on first use; safe to call concurrently.
 */
export async function ensureProviderFloatAccount(db: DbExecutor, providerCode: string): Promise<string> {
  const code = providerFloatCode(providerCode);
  await db
    .insert(ledgerAccounts)
    .values({ code, name: `Supplier float (${providerCode})`, type: "ASSET", currency: "NGN", isSystem: true, allowNegative: true })
    .onConflictDoNothing({ target: ledgerAccounts.code });
  return getAccountIdByCode(db, code);
}

/** Lock a ledger account row and return its balance (for pre-checks inside a transaction). */
export async function lockAccount(db: DbExecutor, accountId: string): Promise<{ balanceKobo: bigint; currency: string }> {
  const [row] = await db
    .select({ balanceKobo: ledgerAccounts.balanceKobo, currency: ledgerAccounts.currency })
    .from(ledgerAccounts)
    .where(eq(ledgerAccounts.id, accountId))
    .for("update");
  if (!row) throw new Error(`ledger account ${accountId} not found`);
  return row;
}

/** Current cached balance (no lock). */
export async function accountBalance(db: DbExecutor, accountId: string): Promise<bigint> {
  const [row] = await db
    .select({ balance: sql<string>`${ledgerAccounts.balanceKobo}::text` })
    .from(ledgerAccounts)
    .where(eq(ledgerAccounts.id, accountId));
  if (!row) throw new Error(`ledger account ${accountId} not found`);
  return BigInt(row.balance);
}
