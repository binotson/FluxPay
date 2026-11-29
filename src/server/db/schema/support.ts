import { boolean, index, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import {
  createdAt,
  id,
  ticketAuthorType,
  ticketPriority,
  ticketStatus,
  timestamps,
  tstz,
} from "./_shared";
import { users } from "./identity";
import { orders } from "./orders";

export const supportTickets = pgTable(
  "support_tickets",
  {
    id: id(),
    /** Public reference, e.g. TKT-7K3QZ9. */
    reference: text("reference").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    orderId: uuid("order_id").references(() => orders.id, { onDelete: "set null" }),
    subject: text("subject").notNull(),
    category: text("category").notNull(),
    priority: ticketPriority("priority").notNull().default("NORMAL"),
    status: ticketStatus("status").notNull().default("OPEN"),
    /** "WEB" | "AI" | "EMAIL" */
    source: text("source").notNull().default("WEB"),
    assignedToUserId: uuid("assigned_to_user_id").references(() => users.id, { onDelete: "set null" }),
    closedAt: tstz("closed_at"),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("support_tickets_reference_uq").on(t.reference),
    index("support_tickets_user_idx").on(t.userId, t.createdAt.desc()),
    index("support_tickets_queue_idx").on(t.status, t.priority, t.createdAt),
  ],
);

export const supportMessages = pgTable(
  "support_messages",
  {
    id: id(),
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => supportTickets.id, { onDelete: "cascade" }),
    authorType: ticketAuthorType("author_type").notNull(),
    authorUserId: uuid("author_user_id").references(() => users.id, { onDelete: "set null" }),
    body: text("body").notNull(),
    /** Staff-only notes are never shown to the customer. */
    isInternal: boolean("is_internal").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [index("support_messages_ticket_idx").on(t.ticketId, t.createdAt)],
);
