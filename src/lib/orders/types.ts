import type { OrderStatus, ServiceType } from "@/lib/dashboard/types";

/** Customer-facing order read models. Kobo as strings. No supplier details. */

export type MeterType = "PREPAID" | "POSTPAID";

export interface OrderDto {
  id: string;
  reference: string;
  serviceType: ServiceType;
  productName: string;
  productSlug: string;
  /** Network or biller name. */
  provider: string | null;
  /** Masked in lists; full on the owner's detail view. */
  destination: string;
  verifiedCustomerName: string | null;
  meterType: MeterType | null;
  amountKobo: string;
  status: OrderStatus;
  /** Customer-safe explanation for failures. */
  message: string | null;
  quoteExpiresAt: string | null;
  createdAt: string;
  confirmedAt: string | null;
  completedAt: string | null;
  /** Electricity only, owner's detail view only, once successful. */
  token: string | null;
  units: string | null;
  refund: { status: "REQUESTED" | "APPROVED" | "PROCESSED" | "REJECTED"; reason: string; rejectionReason: string | null } | null;
}

export interface OrderPage {
  orders: OrderDto[];
  nextCursor: string | null;
}

/** Orders still being worked on: the UI keeps polling these. */
export const IN_FLIGHT_STATUSES: readonly OrderStatus[] = ["PROCESSING", "PENDING", "RECONCILIATION_REQUIRED", "REFUND_PENDING"];
