import "server-only";
import { and, count, desc, eq, isNull } from "drizzle-orm";
import type {
  DashboardSummary,
  RecentOrder,
  WalletActivity,
  WalletOverview,
  WalletSummary,
} from "@/lib/dashboard/types";
import { maskAccountNumber, maskPhone } from "@/lib/mask";
import {
  ledgerAccounts,
  ledgerEntries,
  ledgerTransactions,
  notifications,
  orders,
  rewardAccounts,
  wallets,
} from "@/server/db/schema";
import type { DbExecutor } from "@/server/db/types";

/**
 * Read-only views for the customer dashboard. Every query is scoped to the
 * user id from the verified session; nothing here accepts a user id from
 * the client. Values come straight from the database: when there is no
 * activity the UI shows an empty state, never sample data.
 */

const DEFAULT_CURRENCY = "NGN";

function maskDestination(serviceType: RecentOrder["serviceType"], destination: string): string {
  return serviceType === "DATA" || serviceType === "AIRTIME" ? maskPhone(destination) : maskAccountNumber(destination);
}

async function findWallet(db: DbExecutor, userId: string) {
  const [row] = await db
    .select({
      id: wallets.id,
      currency: wallets.currency,
      status: wallets.status,
      ledgerAccountId: wallets.ledgerAccountId,
      balanceKobo: ledgerAccounts.balanceKobo,
    })
    .from(wallets)
    .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, wallets.ledgerAccountId))
    .where(and(eq(wallets.userId, userId), eq(wallets.currency, DEFAULT_CURRENCY)))
    .limit(1);
  return row;
}

function toWalletSummary(row: NonNullable<Awaited<ReturnType<typeof findWallet>>>): WalletSummary {
  return {
    id: row.id,
    currency: row.currency,
    status: row.status,
    // Customer wallets are liability accounts: a positive balance is money we hold for the customer.
    balanceKobo: row.balanceKobo.toString(),
  };
}

export async function getRecentOrders(db: DbExecutor, userId: string, limit = 5): Promise<RecentOrder[]> {
  const rows = await db
    .select({
      id: orders.id,
      reference: orders.reference,
      serviceType: orders.serviceType,
      destination: orders.destination,
      amountKobo: orders.amountKobo,
      status: orders.status,
      createdAt: orders.createdAt,
    })
    .from(orders)
    .where(eq(orders.userId, userId))
    .orderBy(desc(orders.createdAt))
    .limit(limit);

  return rows.map((r) => ({
    id: r.id,
    reference: r.reference,
    serviceType: r.serviceType,
    destination: maskDestination(r.serviceType, r.destination),
    amountKobo: r.amountKobo.toString(),
    status: r.status,
    createdAt: r.createdAt.toISOString(),
  }));
}

export async function getDashboardSummary(db: DbExecutor, userId: string): Promise<DashboardSummary> {
  const [walletRow, [reward], [unread], recentOrders] = await Promise.all([
    findWallet(db, userId),
    db
      .select({ points: rewardAccounts.pointsBalance })
      .from(rewardAccounts)
      .where(eq(rewardAccounts.userId, userId))
      .limit(1),
    db
      .select({ n: count() })
      .from(notifications)
      .where(
        and(eq(notifications.userId, userId), eq(notifications.channel, "IN_APP"), isNull(notifications.readAt)),
      ),
    getRecentOrders(db, userId),
  ]);

  return {
    wallet: walletRow ? toWalletSummary(walletRow) : null,
    rewardPoints: (reward?.points ?? 0n).toString(),
    unreadNotifications: Number(unread?.n ?? 0),
    recentOrders,
  };
}

export async function getWalletOverview(db: DbExecutor, userId: string, limit = 20): Promise<WalletOverview> {
  const walletRow = await findWallet(db, userId);
  if (!walletRow) return { wallet: null, activity: [] };

  const rows = await db
    .select({
      id: ledgerEntries.id,
      direction: ledgerEntries.direction,
      amountKobo: ledgerEntries.amountKobo,
      balanceAfterKobo: ledgerEntries.balanceAfterKobo,
      type: ledgerTransactions.type,
      description: ledgerTransactions.description,
      postedAt: ledgerTransactions.postedAt,
    })
    .from(ledgerEntries)
    .innerJoin(ledgerTransactions, eq(ledgerTransactions.id, ledgerEntries.transactionId))
    .where(eq(ledgerEntries.accountId, walletRow.ledgerAccountId))
    // account_seq is the true posting order (created_at is the transaction start time).
    .orderBy(desc(ledgerEntries.accountSeq))
    .limit(limit);

  const activity: WalletActivity[] = rows.map((r) => ({
    id: r.id,
    type: r.type,
    description: r.description,
    // Liability account: a CREDIT increases what the customer holds.
    flow: r.direction === "CREDIT" ? "in" : "out",
    amountKobo: r.amountKobo.toString(),
    balanceAfterKobo: r.balanceAfterKobo.toString(),
    postedAt: r.postedAt.toISOString(),
  }));

  return { wallet: toWalletSummary(walletRow), activity };
}
