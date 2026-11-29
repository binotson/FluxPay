import { sql } from "drizzle-orm";
import { boolean, check, index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import {
  id,
  integrationEnvironment,
  kobo,
  paymentProvider,
  paymentStatus,
  timestamps,
  tstz,
  webhookStatus,
} from "./_shared";
import { users } from "./identity";
import { wallets } from "./wallets";

/** Wallet funding attempts through a payment gateway. */
export const paymentTransactions = pgTable(
  "payment_transactions",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    walletId: uuid("wallet_id")
      .notNull()
      .references(() => wallets.id, { onDelete: "restrict" }),
    provider: paymentProvider("provider").notNull(),
    environment: integrationEnvironment("environment").notNull(),
    /** FluxPay-generated reference sent to the gateway. */
    reference: text("reference").notNull(),
    /** Gateway's own transaction id, once verified. */
    providerTransactionId: text("provider_transaction_id"),
    /** Amount the customer asked to fund (credited to wallet). */
    amountKobo: kobo("amount_kobo").notNull(),
    /** Gateway fee reported on verification. */
    feeKobo: kobo("fee_kobo"),
    currency: text("currency").notNull().default("NGN"),
    status: paymentStatus("status").notNull().default("PENDING"),
    channel: text("channel"),
    authorizationUrl: text("authorization_url"),
    paidAt: tstz("paid_at"),
    verifiedAt: tstz("verified_at"),
    failureReason: text("failure_reason"),
    /** Redacted verification response. */
    verificationPayload: jsonb("verification_payload"),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("payment_transactions_reference_uq").on(t.reference),
    uniqueIndex("payment_transactions_provider_txn_uq")
      .on(t.provider, t.providerTransactionId)
      .where(sql`${t.providerTransactionId} IS NOT NULL`),
    index("payment_transactions_user_idx").on(t.userId, t.createdAt.desc()),
    index("payment_transactions_status_idx").on(t.status, t.createdAt),
    check("payment_transactions_amount_ck", sql`${t.amountKobo} > 0`),
    check("payment_transactions_fee_ck", sql`${t.feeKobo} IS NULL OR ${t.feeKobo} >= 0`),
    check("payment_transactions_currency_ck", sql`${t.currency} ~ '^[A-Z]{3}$'`),
  ],
);

/** Raw gateway webhooks, deduplicated before processing. */
export const paymentWebhookEvents = pgTable(
  "payment_webhook_events",
  {
    id: id(),
    provider: paymentProvider("provider").notNull(),
    /** Stable de-duplication key derived from the event (e.g. event + data.id). */
    dedupeKey: text("dedupe_key").notNull(),
    eventType: text("event_type").notNull(),
    reference: text("reference"),
    signatureValid: boolean("signature_valid").notNull(),
    payload: jsonb("payload").notNull(),
    status: webhookStatus("status").notNull().default("RECEIVED"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    receivedAt: tstz("received_at").notNull().defaultNow(),
    processedAt: tstz("processed_at"),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("payment_webhook_events_dedupe_uq").on(t.provider, t.dedupeKey),
    index("payment_webhook_events_reference_idx").on(t.reference),
    index("payment_webhook_events_status_idx").on(t.status),
  ],
);
