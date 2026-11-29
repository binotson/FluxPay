import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import {
  createdAt,
  id,
  idempotencyStatus,
  outboxStatus,
  reconciliationKind,
  reconciliationStatus,
  timestamps,
  tstz,
  webhookStatus,
} from "./_shared";
import { users } from "./identity";

export const idempotencyKeys = pgTable(
  "idempotency_keys",
  {
    id: id(),
    /** Operation scope, e.g. "orders.confirm", "payments.initialize". */
    scope: text("scope").notNull(),
    /** "user:<uuid>" or "system". */
    owner: text("owner").notNull(),
    key: text("key").notNull(),
    /** SHA-256 of the canonical request body — same key + different body = 422. */
    requestHash: text("request_hash").notNull(),
    status: idempotencyStatus("status").notNull().default("IN_PROGRESS"),
    responseStatus: integer("response_status"),
    responseBody: jsonb("response_body"),
    lockedUntil: tstz("locked_until"),
    expiresAt: tstz("expires_at").notNull(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("idempotency_keys_scope_owner_key_uq").on(t.scope, t.owner, t.key),
    index("idempotency_keys_expiry_idx").on(t.expiresAt),
    check("idempotency_keys_key_ck", sql`length(${t.key}) BETWEEN 8 AND 128`),
  ],
);

/** Inbound webhooks from non-payment sources (e.g. VTU suppliers). */
export const webhookEvents = pgTable(
  "webhook_events",
  {
    id: id(),
    /** Source system code, e.g. "vtuagent". */
    source: text("source").notNull(),
    dedupeKey: text("dedupe_key").notNull(),
    eventType: text("event_type").notNull(),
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
    uniqueIndex("webhook_events_source_dedupe_uq").on(t.source, t.dedupeKey),
    index("webhook_events_status_idx").on(t.status),
  ],
);

/**
 * Transactional outbox and job queue. Rows are written in the same DB
 * transaction as the state change; a worker claims them with
 * SELECT … FOR UPDATE SKIP LOCKED.
 */
export const outboxEvents = pgTable(
  "outbox_events",
  {
    id: id(),
    eventType: text("event_type").notNull(),
    aggregateType: text("aggregate_type").notNull(),
    aggregateId: text("aggregate_id").notNull(),
    /** Optional key to prevent enqueueing the same job twice. */
    dedupeKey: text("dedupe_key"),
    payload: jsonb("payload").notNull().default(sql`'{}'::jsonb`),
    status: outboxStatus("status").notNull().default("PENDING"),
    attempts: integer("attempts").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(8),
    nextAttemptAt: tstz("next_attempt_at").notNull().defaultNow(),
    lockedAt: tstz("locked_at"),
    lockedBy: text("locked_by"),
    lastError: text("last_error"),
    processedAt: tstz("processed_at"),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("outbox_events_dedupe_uq").on(t.dedupeKey).where(sql`${t.dedupeKey} IS NOT NULL`),
    index("outbox_events_claim_idx")
      .on(t.nextAttemptAt)
      .where(sql`${t.status} IN ('PENDING','FAILED')`),
    index("outbox_events_aggregate_idx").on(t.aggregateType, t.aggregateId),
    check("outbox_events_attempts_ck", sql`${t.attempts} >= 0 AND ${t.maxAttempts} > 0`),
  ],
);

/** Non-secret runtime configuration editable by admins. */
export const systemSettings = pgTable("system_settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  description: text("description"),
  updatedByUserId: uuid("updated_by_user_id").references(() => users.id, { onDelete: "set null" }),
  ...timestamps(),
});

/** Postgres-backed fixed-window rate limiting (no Redis). */
export const rateLimitBuckets = pgTable(
  "rate_limit_buckets",
  {
    key: text("key").notNull(),
    windowStart: tstz("window_start").notNull(),
    count: integer("count").notNull().default(0),
    expiresAt: tstz("expires_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.key, t.windowStart] }),
    index("rate_limit_buckets_expiry_idx").on(t.expiresAt),
  ],
);

/** Results of reconciliation checks (wallet vs ledger, payments, providers). */
export const reconciliationRecords = pgTable(
  "reconciliation_records",
  {
    id: id(),
    kind: reconciliationKind("kind").notNull(),
    subjectType: text("subject_type").notNull(),
    subjectId: text("subject_id").notNull(),
    status: reconciliationStatus("status").notNull(),
    expected: jsonb("expected"),
    actual: jsonb("actual"),
    resolvedByUserId: uuid("resolved_by_user_id").references(() => users.id, { onDelete: "set null" }),
    resolutionNote: text("resolution_note"),
    resolvedAt: tstz("resolved_at"),
    createdAt: createdAt(),
  },
  (t) => [
    index("reconciliation_records_open_idx").on(t.kind, t.status, t.createdAt),
    index("reconciliation_records_subject_idx").on(t.subjectType, t.subjectId),
  ],
);
