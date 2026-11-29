import { boolean, index, jsonb, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import {
  createdAt,
  id,
  notificationCategory,
  notificationChannel,
  notificationStatus,
  timestamps,
  tstz,
} from "./_shared";
import { users } from "./identity";

export const notifications = pgTable(
  "notifications",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    category: notificationCategory("category").notNull(),
    /** Machine type, e.g. "order.successful", "wallet.funded". */
    type: text("type").notNull(),
    channel: notificationChannel("channel").notNull().default("IN_APP"),
    title: text("title").notNull(),
    body: text("body").notNull(),
    data: jsonb("data"),
    status: notificationStatus("status").notNull().default("PENDING"),
    /** Prevents duplicate notifications for the same event. */
    dedupeKey: text("dedupe_key"),
    sentAt: tstz("sent_at"),
    readAt: tstz("read_at"),
    createdAt: createdAt(),
  },
  (t) => [
    index("notifications_user_idx").on(t.userId, t.createdAt.desc()),
    uniqueIndex("notifications_dedupe_uq").on(t.userId, t.channel, t.dedupeKey),
  ],
);

export const notificationPreferences = pgTable(
  "notification_preferences",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    category: notificationCategory("category").notNull(),
    inApp: boolean("in_app").notNull().default(true),
    email: boolean("email").notNull().default(false),
    push: boolean("push").notNull().default(false),
    sms: boolean("sms").notNull().default(false),
    ...timestamps(),
  },
  (t) => [uniqueIndex("notification_preferences_user_category_uq").on(t.userId, t.category)],
);
