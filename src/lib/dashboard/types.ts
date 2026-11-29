/**
 * Read models for the customer dashboard and wallet screens. Shared by the
 * server (which builds them from the database) and the UI.
 * Money is kobo serialised as a decimal string (bigint is not JSON-safe).
 */

export type ServiceType = "DATA" | "AIRTIME" | "CABLE_TV" | "ELECTRICITY";

export type OrderStatus =
  | "CREATED"
  | "QUOTED"
  | "AWAITING_CONFIRMATION"
  | "PROCESSING"
  | "PENDING"
  | "SUCCESSFUL"
  | "FAILED"
  | "REFUND_PENDING"
  | "REFUNDED"
  | "RECONCILIATION_REQUIRED"
  | "EXPIRED"
  | "CANCELLED";

export type LedgerTransactionType =
  | "WALLET_FUNDING"
  | "PURCHASE_HOLD"
  | "PURCHASE_SETTLEMENT"
  | "PURCHASE_REVERSAL"
  | "REFUND"
  | "REWARD_REDEMPTION"
  | "ADJUSTMENT"
  | "PROVIDER_FLOAT_TOPUP";

export interface WalletSummary {
  id: string;
  currency: string;
  status: "ACTIVE" | "FROZEN" | "CLOSED";
  /** Spendable balance in kobo. */
  balanceKobo: string;
}

export interface RecentOrder {
  id: string;
  reference: string;
  serviceType: ServiceType;
  /** Already masked on the server. */
  destination: string;
  amountKobo: string;
  status: OrderStatus;
  createdAt: string;
}

export interface WalletActivity {
  id: string;
  type: LedgerTransactionType;
  description: string;
  /** "in" = money added to the wallet, "out" = money taken from it. */
  flow: "in" | "out";
  amountKobo: string;
  balanceAfterKobo: string;
  postedAt: string;
}

export interface DashboardSummary {
  wallet: WalletSummary | null;
  rewardPoints: string;
  unreadNotifications: number;
  recentOrders: RecentOrder[];
}

export interface WalletOverview {
  wallet: WalletSummary | null;
  activity: WalletActivity[];
}
