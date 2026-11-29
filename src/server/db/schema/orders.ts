import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import {
  actorType,
  createdAt,
  id,
  kobo,
  meterType,
  orderChannel,
  orderStatus,
  providerTransactionStatus,
  refundStatus,
  serviceType,
  timestamps,
  tstz,
} from "./_shared";
import { users } from "./identity";
import {
  billers,
  networks,
  providerProducts,
  serviceProducts,
  serviceProviders,
} from "./marketplace";

/**
 * An order covers the whole purchase lifecycle, starting at the quote.
 * Money only moves once the order reaches PROCESSING (wallet → escrow).
 *
 * CREATED → QUOTED → AWAITING_CONFIRMATION → PROCESSING → SUCCESSFUL
 *                                                      ↘ PENDING → (reconcile)
 *                                                      ↘ FAILED → REFUND_PENDING → REFUNDED
 *                                                      ↘ RECONCILIATION_REQUIRED
 * QUOTED / AWAITING_CONFIRMATION → EXPIRED | CANCELLED (no money moved)
 */
export const orders = pgTable(
  "orders",
  {
    id: id(),
    /** Public reference shown on receipts, e.g. FXP-20261129-7K3QZ9. */
    reference: text("reference").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    serviceType: serviceType("service_type").notNull(),
    serviceProductId: uuid("service_product_id").references(() => serviceProducts.id, {
      onDelete: "restrict",
    }),
    providerId: uuid("provider_id").references(() => serviceProviders.id, { onDelete: "restrict" }),
    providerProductId: uuid("provider_product_id").references(() => providerProducts.id, {
      onDelete: "restrict",
    }),
    networkId: uuid("network_id").references(() => networks.id, { onDelete: "restrict" }),
    billerId: uuid("biller_id").references(() => billers.id, { onDelete: "restrict" }),
    /** Phone number (E.164), smartcard or meter number. */
    destination: text("destination").notNull(),
    /** Name returned by smartcard / meter verification. */
    verifiedCustomerName: text("verified_customer_name"),
    meterType: meterType("meter_type"),
    /** Snapshot of product name/validity at quote time. */
    productSnapshot: jsonb("product_snapshot").notNull().default(sql`'{}'::jsonb`),
    /** Value of the service delivered (e.g. ₦1,000 airtime). */
    faceValueKobo: kobo("face_value_kobo").notNull(),
    /** Discount applied (promo / reseller). */
    discountKobo: kobo("discount_kobo").notNull().default(sql`0`),
    /** Total charged to the customer's wallet. */
    amountKobo: kobo("amount_kobo").notNull(),
    /** Expected cost from the supplier at quote time. */
    expectedCostKobo: kobo("expected_cost_kobo"),
    currency: text("currency").notNull().default("NGN"),
    status: orderStatus("status").notNull().default("CREATED"),
    channel: orderChannel("channel").notNull().default("WEB"),
    /** Client-supplied idempotency key for the confirm action. */
    idempotencyKey: text("idempotency_key"),
    quoteExpiresAt: tstz("quote_expires_at"),
    confirmedAt: tstz("confirmed_at"),
    completedAt: tstz("completed_at"),
    failureCode: text("failure_code"),
    /** Customer-safe failure message (never raw provider output). */
    failureMessage: text("failure_message"),
    /** Electricity token, encrypted at the application layer. */
    tokenCiphertext: text("token_ciphertext"),
    electricityUnits: text("electricity_units"),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("orders_reference_uq").on(t.reference),
    uniqueIndex("orders_user_idempotency_uq")
      .on(t.userId, t.idempotencyKey)
      .where(sql`${t.idempotencyKey} IS NOT NULL`),
    index("orders_user_created_idx").on(t.userId, t.createdAt.desc()),
    index("orders_status_idx").on(t.status, t.updatedAt),
    index("orders_quote_expiry_idx")
      .on(t.quoteExpiresAt)
      .where(sql`${t.status} IN ('QUOTED','AWAITING_CONFIRMATION')`),
    check("orders_face_value_ck", sql`${t.faceValueKobo} > 0`),
    check("orders_amount_ck", sql`${t.amountKobo} > 0`),
    check("orders_discount_ck", sql`${t.discountKobo} >= 0`),
    check("orders_expected_cost_ck", sql`${t.expectedCostKobo} IS NULL OR ${t.expectedCostKobo} >= 0`),
    check("orders_currency_ck", sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check(
      "orders_confirmed_ck",
      sql`${t.status} IN ('CREATED','QUOTED','AWAITING_CONFIRMATION','EXPIRED','CANCELLED') OR ${t.confirmedAt} IS NOT NULL`,
    ),
  ],
);

/** Append-only audit trail of order state changes. */
export const orderEvents = pgTable(
  "order_events",
  {
    id: id(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "restrict" }),
    fromStatus: orderStatus("from_status"),
    toStatus: orderStatus("to_status"),
    eventType: text("event_type").notNull(),
    actorType: actorType("actor_type").notNull(),
    actorUserId: uuid("actor_user_id").references(() => users.id, { onDelete: "set null" }),
    message: text("message"),
    data: jsonb("data"),
    createdAt: createdAt(),
  },
  (t) => [index("order_events_order_idx").on(t.orderId, t.createdAt)],
);

/**
 * One row per submission to a supplier. The request reference is generated
 * once when the attempt is created and reused for every status query.
 */
export const providerTransactions = pgTable(
  "provider_transactions",
  {
    id: id(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "restrict" }),
    providerId: uuid("provider_id")
      .notNull()
      .references(() => serviceProviders.id, { onDelete: "restrict" }),
    attemptNumber: integer("attempt_number").notNull().default(1),
    /** Reference FluxPay sends to the supplier. Stable for this attempt. */
    requestReference: text("request_reference").notNull(),
    /** Supplier's transaction id, once known. */
    providerTransactionRef: text("provider_transaction_ref"),
    status: providerTransactionStatus("status").notNull().default("SUBMITTING"),
    providerStatusRaw: text("provider_status_raw"),
    /** Actual cost charged by the supplier, if reported. */
    actualCostKobo: kobo("actual_cost_kobo"),
    /** Redacted request/response bodies — no credentials, no full tokens. */
    requestPayload: jsonb("request_payload"),
    responsePayload: jsonb("response_payload"),
    submittedAt: tstz("submitted_at"),
    lastCheckedAt: tstz("last_checked_at"),
    nextCheckAt: tstz("next_check_at"),
    checkCount: integer("check_count").notNull().default(0),
    resolvedAt: tstz("resolved_at"),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("provider_transactions_request_ref_uq").on(t.providerId, t.requestReference),
    uniqueIndex("provider_transactions_order_attempt_uq").on(t.orderId, t.attemptNumber),
    index("provider_transactions_recheck_idx")
      .on(t.nextCheckAt)
      .where(sql`${t.status} IN ('SUBMITTED','PENDING','UNKNOWN')`),
    check("provider_transactions_attempt_ck", sql`${t.attemptNumber} >= 1`),
    check("provider_transactions_cost_ck", sql`${t.actualCostKobo} IS NULL OR ${t.actualCostKobo} >= 0`),
  ],
);

/** Full-order refunds only in the first release (one refund per order). */
export const refunds = pgTable(
  "refunds",
  {
    id: id(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "restrict" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    amountKobo: kobo("amount_kobo").notNull(),
    status: refundStatus("status").notNull().default("REQUESTED"),
    reason: text("reason").notNull(),
    requestedByType: actorType("requested_by_type").notNull(),
    requestedByUserId: uuid("requested_by_user_id").references(() => users.id, { onDelete: "set null" }),
    approvedByUserId: uuid("approved_by_user_id").references(() => users.id, { onDelete: "set null" }),
    approvedAt: tstz("approved_at"),
    processedAt: tstz("processed_at"),
    rejectionReason: text("rejection_reason"),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("refunds_order_uq").on(t.orderId),
    index("refunds_user_idx").on(t.userId, t.createdAt.desc()),
    index("refunds_status_idx").on(t.status),
    check("refunds_amount_ck", sql`${t.amountKobo} > 0`),
  ],
);
