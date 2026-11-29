import { formatNaira, toKobo } from "@/lib/money";
import type { LedgerTransactionType, OrderStatus, ServiceType } from "./types";

export const SERVICE_LABELS: Record<ServiceType, string> = {
  DATA: "Data",
  AIRTIME: "Airtime",
  CABLE_TV: "Cable TV",
  ELECTRICITY: "Electricity",
};

export type StatusTone = "success" | "warning" | "destructive" | "muted";

/** Customer-facing order status: wording and colour. */
export const ORDER_STATUS: Record<OrderStatus, { label: string; tone: StatusTone }> = {
  CREATED: { label: "Draft", tone: "muted" },
  QUOTED: { label: "Awaiting confirmation", tone: "muted" },
  AWAITING_CONFIRMATION: { label: "Awaiting confirmation", tone: "muted" },
  PROCESSING: { label: "Processing", tone: "warning" },
  PENDING: { label: "Processing", tone: "warning" },
  // Shown to customers as processing. Staff see the detailed state.
  RECONCILIATION_REQUIRED: { label: "Processing", tone: "warning" },
  SUCCESSFUL: { label: "Successful", tone: "success" },
  FAILED: { label: "Failed", tone: "destructive" },
  REFUND_PENDING: { label: "Refund in progress", tone: "warning" },
  REFUNDED: { label: "Refunded", tone: "muted" },
  EXPIRED: { label: "Expired", tone: "muted" },
  CANCELLED: { label: "Cancelled", tone: "muted" },
};

export const LEDGER_TYPE_LABELS: Record<LedgerTransactionType, string> = {
  WALLET_FUNDING: "Wallet funding",
  PURCHASE_HOLD: "Purchase",
  PURCHASE_SETTLEMENT: "Purchase completed",
  PURCHASE_REVERSAL: "Purchase reversed",
  REFUND: "Refund",
  REWARD_REDEMPTION: "Reward redeemed",
  ADJUSTMENT: "Adjustment",
  PROVIDER_FLOAT_TOPUP: "Provider top-up",
};

/** Format a kobo string from a read model. */
export function naira(kobo: string): string {
  return formatNaira(toKobo(kobo));
}

/** Points are whole numbers stored as bigint strings. */
export function formatPoints(points: string): string {
  return points.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

// Fixed time zone so server and client render the same text.
const dateTime = new Intl.DateTimeFormat("en-NG", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Africa/Lagos",
});

export function formatDateTime(iso: string): string {
  return dateTime.format(new Date(iso));
}

/** First name for greetings; falls back to nothing rather than guessing. */
export function firstName(displayName: string | null): string | null {
  const first = displayName?.trim().split(/\s+/)[0];
  return first ? first : null;
}

/** Up to two initials for the avatar. */
export function initials(displayName: string | null, email: string | null): string {
  const source = displayName?.trim() || email?.split("@")[0] || "";
  const parts = source.split(/[\s._-]+/).filter(Boolean);
  const letters = parts.length >= 2 ? `${parts[0]![0]}${parts[1]![0]}` : source.slice(0, 2);
  return letters.toUpperCase() || "?";
}
