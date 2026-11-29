import "server-only";
import { and, desc, eq } from "drizzle-orm";
import { adminAuditLogs, notifications, orderEvents, orders, refunds, wallets } from "@/server/db/schema";
import type { Database, DbExecutor } from "@/server/db/types";
import { ApiError } from "@/server/http/response";
import { getSystemAccountId, lockAccount } from "@/server/services/ledger/accounts";
import { inMoneyTransaction, postLedgerTransaction } from "@/server/services/ledger/posting";
import type { StaffActor as AnyStaffActor } from "@/server/services/catalogue/admin-catalogue-service";

/** Refund decisions always belong to a signed-in person, never an operator script. */
type StaffActor = AnyStaffActor & { userId: string };

/**
 * Refunds for orders that were DELIVERED (settled) but the customer reports a
 * problem. Failed purchases never need this: their hold is reversed
 * automatically. One refund per order (full amount), staff-approved.
 *
 * Ledger (REFUND): Cr customer_wallet, Dr sales_revenue. Lock order: wallet first.
 */

export const REFUND_WINDOW_MS = 7 * 24 * 3_600_000;

export async function requestRefund(db: Database, input: { userId: string; orderId: string; reason: string; now: Date }) {
  return db.transaction(async (tx) => {
    const [order] = await tx.select().from(orders).where(eq(orders.id, input.orderId)).for("update");
    if (!order || order.userId !== input.userId) throw new ApiError(404, "NOT_FOUND", "Order not found.");
    if (order.status !== "SUCCESSFUL") throw new ApiError(409, "CONFLICT", "Only completed purchases can be refunded.");
    if (!order.completedAt || input.now.getTime() - order.completedAt.getTime() > REFUND_WINDOW_MS) {
      throw new ApiError(409, "CONFLICT", "Refunds can be requested within 7 days of purchase.");
    }
    const [existing] = await tx.select({ id: refunds.id }).from(refunds).where(eq(refunds.orderId, order.id));
    if (existing) throw new ApiError(409, "CONFLICT", "A refund has already been requested for this order.");

    const [refund] = await tx
      .insert(refunds)
      .values({
        orderId: order.id,
        userId: order.userId,
        amountKobo: order.amountKobo,
        reason: input.reason,
        requestedByType: "CUSTOMER",
        requestedByUserId: input.userId,
      })
      .returning();
    await tx.update(orders).set({ status: "REFUND_PENDING" }).where(eq(orders.id, order.id));
    await tx.insert(orderEvents).values({
      orderId: order.id,
      fromStatus: "SUCCESSFUL",
      toStatus: "REFUND_PENDING",
      eventType: "order.refund_requested",
      actorType: "CUSTOMER",
      actorUserId: input.userId,
    });
    return refund!;
  });
}

export async function listRefunds(db: DbExecutor, status?: "REQUESTED" | "APPROVED" | "PROCESSED" | "REJECTED") {
  const rows = await db
    .select({ refund: refunds, reference: orders.reference, serviceType: orders.serviceType })
    .from(refunds)
    .innerJoin(orders, eq(orders.id, refunds.orderId))
    .where(status ? eq(refunds.status, status) : undefined)
    .orderBy(desc(refunds.createdAt))
    .limit(200);
  return rows.map(({ refund, reference, serviceType }) => ({
    id: refund.id,
    orderId: refund.orderId,
    orderReference: reference,
    serviceType,
    amountKobo: refund.amountKobo.toString(),
    status: refund.status,
    reason: refund.reason,
    rejectionReason: refund.rejectionReason,
    createdAt: refund.createdAt.toISOString(),
    processedAt: refund.processedAt?.toISOString() ?? null,
  }));
}

async function lockRefund(tx: DbExecutor, refundId: string) {
  const [refund] = await tx.select().from(refunds).where(eq(refunds.id, refundId)).for("update");
  if (!refund) throw new ApiError(404, "NOT_FOUND", "Refund not found.");
  if (refund.status !== "REQUESTED") throw new ApiError(409, "CONFLICT", `This refund is already ${refund.status.toLowerCase()}.`);
  return refund;
}

export async function approveRefund(db: Database, actor: StaffActor, refundId: string, reason: string, now: Date) {
  await inMoneyTransaction(db, async (tx) => {
    const refund = await lockRefund(tx, refundId);
    const [order] = await tx.select().from(orders).where(eq(orders.id, refund.orderId)).for("update");
    if (!order || order.status !== "REFUND_PENDING") throw new ApiError(409, "CONFLICT", "The order is not awaiting a refund.");
    const [wallet] = await tx
      .select({ ledgerAccountId: wallets.ledgerAccountId })
      .from(wallets)
      .where(and(eq(wallets.userId, order.userId), eq(wallets.currency, order.currency)));
    if (!wallet) throw new Error("wallet missing");

    await lockAccount(tx, wallet.ledgerAccountId);
    const revenue = await getSystemAccountId(tx, "salesRevenue");
    await postLedgerTransaction(tx, {
      reference: `REFUND:${order.reference}`,
      type: "REFUND",
      description: "Refund",
      currency: order.currency,
      orderId: order.id,
      refundId: refund.id,
      actorType: "STAFF",
      actorUserId: actor.userId,
      metadata: { reason: reason.slice(0, 300) },
      lines: [
        { accountId: wallet.ledgerAccountId, direction: "CREDIT", amountKobo: refund.amountKobo },
        { accountId: revenue, direction: "DEBIT", amountKobo: refund.amountKobo },
      ],
    });

    await tx
      .update(refunds)
      .set({ status: "PROCESSED", approvedByUserId: actor.userId, approvedAt: now, processedAt: now })
      .where(eq(refunds.id, refund.id));
    await tx.update(orders).set({ status: "REFUNDED" }).where(eq(orders.id, order.id));
    await tx.insert(orderEvents).values({
      orderId: order.id,
      fromStatus: "REFUND_PENDING",
      toStatus: "REFUNDED",
      eventType: "order.refunded",
      actorType: "STAFF",
      actorUserId: actor.userId,
    });
    await tx.insert(adminAuditLogs).values({
      actorUserId: actor.userId,
      actorRole: actor.role,
      action: "refund.approved",
      targetType: "refund",
      targetId: refund.id,
      reason,
      before: { status: "REQUESTED" },
      after: { status: "PROCESSED", amountKobo: refund.amountKobo.toString() },
      ipHash: actor.ipHash,
      userAgent: actor.userAgent?.slice(0, 300) ?? null,
    });
    await tx
      .insert(notifications)
      .values({
        userId: order.userId,
        category: "TRANSACTIONS",
        type: "order.refunded",
        channel: "IN_APP",
        title: "Refund processed",
        body: "Your refund has been added to your wallet.",
        data: { orderId: order.id },
        status: "SENT",
        dedupeKey: `order.refunded:${order.id}`,
        sentAt: now,
      })
      .onConflictDoNothing();
  });
}

export async function rejectRefund(db: Database, actor: StaffActor, refundId: string, reason: string, now: Date) {
  await db.transaction(async (tx) => {
    const refund = await lockRefund(tx, refundId);
    await tx.update(refunds).set({ status: "REJECTED", rejectionReason: reason, approvedByUserId: actor.userId, approvedAt: now }).where(eq(refunds.id, refund.id));
    await tx.update(orders).set({ status: "SUCCESSFUL" }).where(and(eq(orders.id, refund.orderId), eq(orders.status, "REFUND_PENDING")));
    await tx.insert(orderEvents).values({
      orderId: refund.orderId,
      fromStatus: "REFUND_PENDING",
      toStatus: "SUCCESSFUL",
      eventType: "order.refund_rejected",
      actorType: "STAFF",
      actorUserId: actor.userId,
      message: reason.slice(0, 300),
    });
    await tx.insert(adminAuditLogs).values({
      actorUserId: actor.userId,
      actorRole: actor.role,
      action: "refund.rejected",
      targetType: "refund",
      targetId: refund.id,
      reason,
      before: { status: "REQUESTED" },
      after: { status: "REJECTED" },
      ipHash: actor.ipHash,
      userAgent: actor.userAgent?.slice(0, 300) ?? null,
    });
  });
}
