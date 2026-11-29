import { sql } from "drizzle-orm";
import { bigint, boolean, check, index, integer, jsonb, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import {
  aiChannel,
  aiConfirmationStatus,
  aiMessageRole,
  createdAt,
  id,
  languageCode,
  timestamps,
  tstz,
} from "./_shared";
import { users } from "./identity";
import { orders } from "./orders";

export const aiConversations = pgTable(
  "ai_conversations",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title"),
    language: languageCode("language").notNull().default("en"),
    channel: aiChannel("channel").notNull().default("TEXT"),
    archivedAt: tstz("archived_at"),
    lastMessageAt: tstz("last_message_at"),
    ...timestamps(),
  },
  (t) => [index("ai_conversations_user_idx").on(t.userId, t.lastMessageAt.desc())],
);

export const aiMessages = pgTable(
  "ai_messages",
  {
    id: id(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => aiConversations.id, { onDelete: "cascade" }),
    /** Denormalised owner for cheap ownership checks. */
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: aiMessageRole("role").notNull(),
    content: text("content"),
    toolName: text("tool_name"),
    toolCallId: text("tool_call_id"),
    toolInput: jsonb("tool_input"),
    toolOutput: jsonb("tool_output"),
    /** Raw voice transcript, if the message came from speech. */
    transcript: text("transcript"),
    model: text("model"),
    createdAt: createdAt(),
  },
  (t) => [index("ai_messages_conversation_idx").on(t.conversationId, t.createdAt)],
);

export const aiUsage = pgTable(
  "ai_usage",
  {
    id: id(),
    userId: uuid("user_id").references(() => users.id, { onDelete: "set null" }),
    conversationId: uuid("conversation_id").references(() => aiConversations.id, { onDelete: "set null" }),
    /** "llm" | "stt" | "tts" */
    kind: text("kind").notNull(),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    /** Audio seconds for speech usage. */
    audioSeconds: integer("audio_seconds"),
    /** Estimated cost in micro-USD (1e-6 USD), integer to avoid floats. */
    costMicroUsd: bigint("cost_micro_usd", { mode: "bigint" }).notNull().default(sql`0`),
    latencyMs: integer("latency_ms"),
    success: boolean("success").notNull(),
    errorCode: text("error_code"),
    createdAt: createdAt(),
  },
  (t) => [
    index("ai_usage_created_idx").on(t.createdAt),
    index("ai_usage_user_idx").on(t.userId, t.createdAt),
    check("ai_usage_kind_ck", sql`${t.kind} IN ('llm','stt','tts')`),
    check("ai_usage_tokens_ck", sql`${t.inputTokens} >= 0 AND ${t.outputTokens} >= 0 AND ${t.costMicroUsd} >= 0`),
  ],
);

/**
 * Single-use confirmation bound to one user, one order (quote) and one
 * exact payload (amount + product + destination). Only the hash of the
 * token is stored.
 */
export const aiActionConfirmations = pgTable(
  "ai_action_confirmations",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    conversationId: uuid("conversation_id").references(() => aiConversations.id, { onDelete: "set null" }),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "cascade" }),
    action: text("action").notNull(),
    tokenHash: text("token_hash").notNull(),
    /** SHA-256 over the canonical purchase payload the user approved. */
    payloadHash: text("payload_hash").notNull(),
    status: aiConfirmationStatus("status").notNull().default("PENDING"),
    expiresAt: tstz("expires_at").notNull(),
    consumedAt: tstz("consumed_at"),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("ai_action_confirmations_token_uq").on(t.tokenHash),
    // Only one live confirmation per order at a time.
    uniqueIndex("ai_action_confirmations_pending_order_uq")
      .on(t.orderId)
      .where(sql`${t.status} = 'PENDING'`),
    index("ai_action_confirmations_user_idx").on(t.userId),
    check("ai_action_confirmations_action_ck", sql`${t.action} IN ('CONFIRM_PURCHASE')`),
  ],
);
