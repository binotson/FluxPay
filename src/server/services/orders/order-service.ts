import "server-only";
import { randomBytes } from "node:crypto";
import { and, desc, eq, inArray, lt, or, sql } from "drizzle-orm";
import { maskAccountNumber, maskPhone } from "@/lib/mask";
import type { OrderDto, OrderPage } from "@/lib/orders/types";
import { normaliseAccountNumber, normaliseNigerianPhone } from "@/lib/validation/orders";
import type { Deps } from "@/server/container";
import { classifyDbError } from "@/server/db/errors";
import { notifications, orderEvents, orders, providerTransactions, reconciliationRecords, refunds } from "@/server/db/schema";
import type { Database, DbExecutor, DbTransaction } from "@/server/db/types";
import { ApiError } from "@/server/http/response";
import type { Delivery, MeterType, PurchaseOutcome, QueryOutcome } from "@/server/integrations/vtu/vtu-provider";
import { SupplierError } from "@/server/integrations/vtu/vtu-provider";
import { logger } from "@/server/observability/logger";
import { decryptField, encryptField, isEncryptionConfigured } from "@/server/security/encryption";
import { loadCatalogue, type CatalogueEntry } from "@/server/services/catalogue/catalogue-service";
import { currentSupplierEnvironment } from "@/server/services/catalogue/environment";
import { priceAmount } from "@/server/services/catalogue/pricing";
import { inMoneyTransaction } from "@/server/services/ledger/posting";
import { holdFundsForOrder, reverseOrderHold, settleOrder } from "@/server/services/wallet/wallet-service";

/**
 * Purchases.
 *
 *   quote ──► confirm ──► [tx: PROCESSING + hold funds + supplier attempt]
 *                          ──► supplier call (outside any transaction)
 *                          ──► [tx: apply outcome]
 *
 * Outcome rules (see docs/SUPPLIER_PAYBETA.md):
 *  - delivered      → settle (escrow → revenue, actual supplier cost), SUCCESSFUL
 *  - confirmed fail → reverse (escrow → wallet), FAILED
 *  - anything else  → PENDING; the reconciliation worker re-queries the
 *                     supplier with the SAME reference. Never re-purchased,
 *                     never refunded on a guess. After many checks the order
 *                     is flagged RECONCILIATION_REQUIRED for staff.
 */

export type OrderDeps = Pick<Deps, "db" | "vtu" | "now">;

export const QUOTE_TTL_MS = 5 * 60_000;
/** Supplier "not found" only proves failure after this long (Paybeta: wait ≥ 2 min). */
export const NOT_FOUND_GRACE_MS = 10 * 60_000;
/** Re-check schedule after submission (minutes); then every 6 hours. */
export const RECHECK_MINUTES = [2, 3, 5, 10, 15, 30, 60, 120, 240, 360];
/** After this many inconclusive checks, staff are alerted (checks continue). */
export const FLAG_AFTER_CHECKS = 10;

const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const LAGOS_DATE = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos", year: "numeric", month: "2-digit", day: "2-digit" });

function randomCode(n: number): string {
  return [...randomBytes(n)].map((b) => ALPHABET[b % ALPHABET.length]).join("");
}

function ymd(now: Date): string {
  return LAGOS_DATE.format(now).replaceAll("-", "");
}

/** Customer-facing order reference, e.g. FXP-20261129-7K3QZ9. */
/** Supplier rule: identical airtime purchases are refused for 5 minutes. */
export const IDENTICAL_AIRTIME_WINDOW_MS = 5 * 60_000;

export function newOrderReference(now: Date): string {
  return `FXP-${ymd(now)}-${randomCode(6)}`;
}

/** Reference sent to the supplier: alphanumeric only (supplier-safe), unique per attempt. */
export function newSupplierReference(now: Date): string {
  return `FXPV${ymd(now)}${randomCode(10)}`;
}

export function nextCheckDelayMs(checkCount: number): number {
  return (RECHECK_MINUTES[checkCount] ?? 360) * 60_000;
}

interface Snapshot {
  slug: string;
  name: string;
  provider: string | null;
  providerCode: string;
  providerProductCode: string;
  supplierMeta: Record<string, string>;
  customerAddress?: string | null;
}

type OrderRow = typeof orders.$inferSelect;

async function addEvent(
  tx: DbExecutor,
  orderId: string,
  from: OrderRow["status"] | null,
  to: OrderRow["status"] | null,
  eventType: string,
  opts: { actorType?: "SYSTEM" | "CUSTOMER" | "WORKER" | "STAFF"; actorUserId?: string | null; message?: string; data?: Record<string, unknown> } = {},
) {
  await tx.insert(orderEvents).values({
    orderId,
    fromStatus: from,
    toStatus: to,
    eventType,
    actorType: opts.actorType ?? "SYSTEM",
    actorUserId: opts.actorUserId ?? null,
    message: opts.message ?? null,
    data: opts.data ?? null,
  });
}

async function notify(tx: DbExecutor, userId: string, dedupeKey: string, title: string, body: string, data: Record<string, unknown>) {
  await tx
    .insert(notifications)
    .values({ userId, category: "TRANSACTIONS", type: dedupeKey.split(":")[0]!, channel: "IN_APP", title, body, data, status: "SENT", dedupeKey, sentAt: new Date() })
    .onConflictDoNothing();
}

// ─── Destinations ───────────────────────────────────────────────────────────

export function normaliseDestination(serviceType: OrderRow["serviceType"], input: string): string {
  const value =
    serviceType === "DATA" || serviceType === "AIRTIME"
      ? normaliseNigerianPhone(input)
      : normaliseAccountNumber(input, serviceType === "CABLE_TV" ? "SMARTCARD" : "METER");
  if (!value) {
    const what = serviceType === "CABLE_TV" ? "smartcard/IUC number" : serviceType === "ELECTRICITY" ? "meter number" : "Nigerian phone number";
    throw new ApiError(400, "VALIDATION_FAILED", `Enter a valid ${what}.`);
  }
  return value;
}

function maskDestination(serviceType: OrderRow["serviceType"], destination: string): string {
  return serviceType === "DATA" || serviceType === "AIRTIME" ? maskPhone(destination) : maskAccountNumber(destination);
}

// ─── Read models ────────────────────────────────────────────────────────────

const FAILURE_MESSAGES: Record<string, string> = {
  SUPPLIER_FAILED: "The purchase could not be completed. Your money has been returned to your wallet.",
  SUPPLIER_NOT_FOUND: "The purchase could not be completed. Your money has been returned to your wallet.",
};

export function toOrderDto(
  o: OrderRow,
  opts: { full?: boolean; refund?: typeof refunds.$inferSelect | null } = {},
): OrderDto {
  const snap = o.productSnapshot as Partial<Snapshot>;
  let token: string | null = null;
  if (opts.full && o.tokenCiphertext && o.status !== "QUOTED") {
    try {
      token = decryptField(o.tokenCiphertext, o.id);
    } catch {
      logger.error("order token could not be decrypted", { orderId: o.id });
    }
  }
  const pending = o.status === "PENDING" || o.status === "PROCESSING" || o.status === "RECONCILIATION_REQUIRED";
  return {
    id: o.id,
    reference: o.reference,
    serviceType: o.serviceType,
    productName: snap.name ?? "",
    productSlug: snap.slug ?? "",
    provider: snap.provider ?? null,
    destination: opts.full ? o.destination : maskDestination(o.serviceType, o.destination),
    verifiedCustomerName: o.verifiedCustomerName,
    meterType: o.meterType,
    amountKobo: o.amountKobo.toString(),
    status: o.status,
    message:
      o.failureMessage ??
      (pending ? "Your purchase is being confirmed with the provider. You don't need to do anything." : null),
    quoteExpiresAt: o.quoteExpiresAt?.toISOString() ?? null,
    createdAt: o.createdAt.toISOString(),
    confirmedAt: o.confirmedAt?.toISOString() ?? null,
    completedAt: o.completedAt?.toISOString() ?? null,
    token,
    units: o.electricityUnits,
    refund: opts.refund
      ? { status: opts.refund.status, reason: opts.refund.reason, rejectionReason: opts.refund.rejectionReason }
      : null,
  };
}

export async function getOrderForUser(db: DbExecutor, userId: string, orderId: string): Promise<OrderDto> {
  const [o] = await db.select().from(orders).where(and(eq(orders.id, orderId), eq(orders.userId, userId)));
  if (!o) throw new ApiError(404, "NOT_FOUND", "Order not found.");
  const [refund] = await db.select().from(refunds).where(eq(refunds.orderId, o.id));
  return toOrderDto(o, { full: true, refund: refund ?? null });
}

/** Newest first; cursor = "<createdAt ISO>|<id>". Quotes that were never confirmed are hidden. */
export async function listOrdersForUser(db: DbExecutor, userId: string, opts: { cursor?: string; limit?: number }): Promise<OrderPage> {
  const limit = opts.limit ?? 20;
  const conds = [eq(orders.userId, userId), inArray(orders.status, ["PROCESSING", "PENDING", "SUCCESSFUL", "FAILED", "REFUND_PENDING", "REFUNDED", "RECONCILIATION_REQUIRED"])];
  if (opts.cursor) {
    const [at, id] = opts.cursor.split("|");
    const date = at ? new Date(at) : null;
    if (!date || Number.isNaN(date.getTime()) || !id || !/^[0-9a-f-]{36}$/.test(id)) {
      throw new ApiError(400, "VALIDATION_FAILED", "Invalid cursor.");
    }
    conds.push(or(lt(orders.createdAt, date), and(eq(orders.createdAt, date), lt(orders.id, id)))!);
  }
  const rows = await db.select().from(orders).where(and(...conds)).orderBy(desc(orders.createdAt), desc(orders.id)).limit(limit + 1);
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return {
    orders: page.map((o) => toOrderDto(o)),
    nextCursor: rows.length > limit && last ? `${last.createdAt.toISOString()}|${last.id}` : null,
  };
}

// ─── Quote ──────────────────────────────────────────────────────────────────

export interface QuoteInput {
  userId: string;
  productSlug: string;
  destination: string;
  amountKobo?: bigint;
  meterType?: MeterType;
  channel?: OrderRow["channel"];
}

async function sellableEntry(db: DbExecutor, slug: string): Promise<CatalogueEntry> {
  const [entry] = await loadCatalogue(db, { environment: currentSupplierEnvironment(), slug });
  if (!entry || !entry.sellable || !entry.pricing.ok || !entry.offers[0]) {
    throw new ApiError(404, "PRODUCT_UNAVAILABLE", "This product is not available right now.");
  }
  return entry;
}

export async function createQuote(d: OrderDeps, input: QuoteInput): Promise<OrderDto> {
  if (!d.vtu.configured) throw new ApiError(503, "SERVICE_UNAVAILABLE", "Purchases are temporarily unavailable.");
  const entry = await sellableEntry(d.db, input.productSlug);
  const offer = entry.offers[0]!;
  if (offer.providerCode !== d.vtu.code) throw new ApiError(404, "PRODUCT_UNAVAILABLE", "This product is not available right now.");
  if (!entry.pricing.ok) throw new Error("unreachable");

  const product = entry.product;
  const destination = normaliseDestination(product.serviceType, input.destination);

  // Price.
  let amountKobo: bigint;
  let expectedCostKobo: bigint;
  /** What the supplier is asked to deliver: its own package price, or the chosen amount. Never our retail price. */
  let faceValueKobo: bigint;
  if (entry.pricing.price.type === "FIXED") {
    if (input.amountKobo !== undefined && input.amountKobo !== entry.pricing.price.priceKobo) {
      throw new ApiError(400, "VALIDATION_FAILED", "This product has a fixed price; do not send an amount.");
    }
    amountKobo = entry.pricing.price.priceKobo;
    expectedCostKobo = entry.pricing.price.costKobo;
    faceValueKobo = entry.pricing.price.costKobo; // the supplier's listed package price
  } else {
    if (input.amountKobo === undefined) throw new ApiError(400, "VALIDATION_FAILED", "Choose an amount.");
    const check = priceAmount(entry.pricing.price, input.amountKobo);
    if (!check.ok) {
      const p = entry.pricing.price;
      throw new ApiError(400, "VALIDATION_FAILED", `Choose a whole-naira amount between ₦${p.minKobo / 100n} and ₦${p.maxKobo / 100n}.`);
    }
    amountKobo = check.priceKobo;
    expectedCostKobo = check.costKobo;
    faceValueKobo = input.amountKobo;
  }

  // Paybeta refuses an identical airtime purchase (same network, number and amount)
  // within 5 minutes: HTTP 409 "Duplicate transaction" (seen in its sandbox, 2026-11-29).
  // Tell the customer now instead of submitting a purchase that will be refused.
  if (product.serviceType === "AIRTIME") {
    const since = new Date(d.now().getTime() - IDENTICAL_AIRTIME_WINDOW_MS);
    const [recent] = await d.db
      .select({ id: orders.id })
      .from(orders)
      .where(
        and(
          eq(orders.userId, input.userId),
          eq(orders.serviceProductId, product.id),
          eq(orders.destination, destination),
          eq(orders.faceValueKobo, faceValueKobo),
          inArray(orders.status, ["PROCESSING", "PENDING", "SUCCESSFUL", "RECONCILIATION_REQUIRED"]),
          sql`${orders.confirmedAt} > ${since.toISOString()}`,
        ),
      )
      .limit(1);
    if (recent) {
      throw new ApiError(
        409,
        "DUPLICATE_PURCHASE",
        "You bought this same airtime a moment ago. The network blocks identical top-ups for 5 minutes: wait a few minutes or choose a different amount.",
      );
    }
  }

  // Verify the account with the supplier (outside any transaction).
  let verifiedName: string | null = null;
  let customerAddress: string | null = null;
  let meterType: MeterType | null = null;
  if (product.serviceType === "CABLE_TV" || product.serviceType === "ELECTRICITY") {
    if (product.serviceType === "ELECTRICITY") {
      if (!isEncryptionConfigured()) throw new ApiError(503, "SERVICE_UNAVAILABLE", "Electricity purchases are temporarily unavailable.");
      if (!input.meterType) throw new ApiError(400, "VALIDATION_FAILED", "Choose prepaid or postpaid.");
      meterType = input.meterType;
      const biller = entry.biller;
      if (biller && ((meterType === "PREPAID" && !biller.supportsPrepaid) || (meterType === "POSTPAID" && !biller.supportsPostpaid))) {
        throw new ApiError(400, "VALIDATION_FAILED", `This provider does not support ${meterType.toLowerCase()} meters.`);
      }
    }
    try {
      const v = await d.vtu.validateCustomer(
        product.serviceType === "CABLE_TV"
          ? { kind: "CABLE_TV", meta: offer.meta, smartCardNumber: destination }
          : { kind: "ELECTRICITY", meta: offer.meta, meterNumber: destination, meterType: meterType! },
      );
      verifiedName = v.customerName;
      customerAddress = v.customerAddress;
      if (v.minimumAmountKobo !== null && amountKobo < v.minimumAmountKobo) {
        throw new ApiError(400, "VALIDATION_FAILED", `The minimum for this meter is ₦${(Number(v.minimumAmountKobo) / 100).toFixed(2)}.`);
      }
    } catch (err) {
      if (err instanceof ApiError) throw err;
      if (err instanceof SupplierError && (err.kind === "REJECTED" || err.kind === "NOT_FOUND")) {
        throw new ApiError(400, "VALIDATION_FAILED", "We couldn't verify that number with the provider. Please check it and try again.");
      }
      throw new ApiError(503, "SERVICE_UNAVAILABLE", "We couldn't reach the provider to verify this number. Please try again.");
    }
  }

  const now = d.now();
  const snapshot: Snapshot = {
    slug: product.slug,
    name: product.name,
    provider: entry.network?.name ?? entry.biller?.name ?? null,
    providerCode: offer.providerCode,
    providerProductCode: offer.providerProductCode,
    supplierMeta: offer.meta,
    customerAddress,
  };

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const [created] = await d.db
        .insert(orders)
        .values({
          reference: newOrderReference(now),
          userId: input.userId,
          serviceType: product.serviceType,
          serviceProductId: product.id,
          providerId: offer.providerId,
          providerProductId: offer.providerProductId,
          networkId: product.networkId,
          billerId: product.billerId,
          destination,
          verifiedCustomerName: verifiedName,
          meterType,
          productSnapshot: snapshot,
          faceValueKobo,
          amountKobo,
          expectedCostKobo,
          currency: product.currency,
          status: "QUOTED",
          channel: input.channel ?? "WEB",
          quoteExpiresAt: new Date(now.getTime() + QUOTE_TTL_MS),
          createdAt: now,
        })
        .returning();
      await addEvent(d.db, created!.id, null, "QUOTED", "order.quoted", { actorType: "CUSTOMER", actorUserId: input.userId });
      return toOrderDto(created!, { full: true });
    } catch (err) {
      if (classifyDbError(err)?.constraint === "orders_reference_uq" && attempt < 2) continue;
      throw err;
    }
  }
  throw new Error("unreachable");
}

// ─── Confirm & submit ───────────────────────────────────────────────────────

export interface ConfirmInput {
  userId: string;
  orderId: string;
  idempotencyKey: string;
}

/**
 * Confirm a quote: hold the funds and buy from the supplier. Safe to call
 * repeatedly with the same idempotency key: only the first call buys.
 */
export async function confirmOrder(d: OrderDeps, input: ConfirmInput): Promise<OrderDto> {
  // Same key used before (possibly for this order): return that order.
  const [byKey] = await d.db
    .select()
    .from(orders)
    .where(and(eq(orders.userId, input.userId), eq(orders.idempotencyKey, input.idempotencyKey)));
  if (byKey) return getOrderForUser(d.db, input.userId, byKey.id);

  const now = d.now();
  const [current] = await d.db.select().from(orders).where(and(eq(orders.id, input.orderId), eq(orders.userId, input.userId)));
  if (!current) throw new ApiError(404, "NOT_FOUND", "Order not found.");
  if (current.status === "QUOTED" && current.quoteExpiresAt && current.quoteExpiresAt <= now) {
    await expireQuote(d.db, current.id);
    throw new ApiError(409, "QUOTE_EXPIRED", "This quote has expired. Please get a new price.");
  }

  const attempt = await inMoneyTransaction(d.db, async (tx) => {
    const [order] = await tx.select().from(orders).where(eq(orders.id, input.orderId)).for("update");
    if (!order || order.userId !== input.userId) throw new ApiError(404, "NOT_FOUND", "Order not found.");
    if (order.status !== "QUOTED") {
      // A concurrent retry with the same key already confirmed it: report, don't buy again.
      if (order.idempotencyKey === input.idempotencyKey) return null;
      throw new ApiError(409, "CONFLICT", "This order has already been confirmed.");
    }
    if (order.quoteExpiresAt && order.quoteExpiresAt <= now) throw new ApiError(409, "QUOTE_EXPIRED", "This quote has expired. Please get a new price.");

    // The product must still be on sale at the quoted price.
    const snap = order.productSnapshot as Snapshot;
    const entry = await sellableEntry(tx, snap.slug).catch(() => null);
    const offer = entry?.offers[0];
    if (!entry || !entry.pricing.ok || !offer || offer.providerProductId !== order.providerProductId) {
      throw new ApiError(409, "PRODUCT_UNAVAILABLE", "This product is no longer available. Please choose another.");
    }
    const priceStillValid =
      entry.pricing.price.type === "FIXED"
        ? entry.pricing.price.priceKobo === order.amountKobo
        : priceAmount(entry.pricing.price, order.amountKobo).ok;
    if (!priceStillValid) throw new ApiError(409, "PRICE_CHANGED", "The price has changed. Please review the new price.");

    const [updated] = await tx
      .update(orders)
      .set({ status: "PROCESSING", confirmedAt: now, idempotencyKey: input.idempotencyKey })
      .where(eq(orders.id, order.id))
      .returning();
    await holdFundsForOrder(tx, { orderId: order.id, actorType: "CUSTOMER", actorUserId: input.userId });

    const [pt] = await tx
      .insert(providerTransactions)
      .values({
        orderId: order.id,
        providerId: order.providerId!,
        attemptNumber: 1,
        requestReference: newSupplierReference(now),
        status: "SUBMITTING",
        requestPayload: { serviceType: order.serviceType, product: snap.providerProductCode, amountKobo: order.amountKobo.toString() },
        submittedAt: now,
        // If this process dies mid-call, the worker picks the attempt up and queries it.
        nextCheckAt: new Date(now.getTime() + nextCheckDelayMs(0)),
      })
      .returning();
    await addEvent(tx, order.id, "QUOTED", "PROCESSING", "order.confirmed", { actorType: "CUSTOMER", actorUserId: input.userId });
    return { order: updated!, attempt: pt! };
  });

  if (!attempt) return getOrderForUser(d.db, input.userId, input.orderId);

  // Outside any transaction: the supplier call.
  const snap = attempt.order.productSnapshot as Snapshot;
  let outcome: PurchaseOutcome;
  try {
    outcome = await d.vtu.purchase({
      reference: attempt.attempt.requestReference,
      serviceType: attempt.order.serviceType,
      product: { code: snap.providerProductCode, meta: snap.supplierMeta },
      destination: attempt.order.destination,
      // The supplier's amount (face value), not what the customer paid us.
      amountKobo: attempt.order.faceValueKobo,
      customerName: attempt.order.verifiedCustomerName ?? undefined,
      customerAddress: snap.customerAddress ?? undefined,
      meterType: attempt.order.meterType ?? undefined,
    });
  } catch (err) {
    logger.error("supplier purchase threw", { orderId: attempt.order.id, error: err instanceof Error ? err.name : "unknown" });
    outcome = { status: "UNKNOWN", reason: "exception" };
  }
  if (outcome.status === "REJECTED" && outcome.reason === "INSUFFICIENT_SUPPLIER_BALANCE") {
    logger.error("supplier wallet balance too low", { supplier: d.vtu.code, orderId: attempt.order.id });
  }

  await applyOutcome(d, attempt.attempt.id, fromPurchase(outcome), "submit");
  return getOrderForUser(d.db, input.userId, attempt.order.id);
}

// ─── Outcomes ───────────────────────────────────────────────────────────────

export type Resolution =
  | { kind: "DELIVERED"; delivery: Delivery }
  | { kind: "FAILED"; code: "SUPPLIER_FAILED" | "SUPPLIER_NOT_FOUND"; detail: string | null }
  | { kind: "INCONCLUSIVE"; status: "SUBMITTED" | "PENDING" | "UNKNOWN"; detail: string };

/** A purchase response alone never proves failure: rejections are confirmed by query. */
export function fromPurchase(o: PurchaseOutcome): Resolution {
  switch (o.status) {
    case "SUCCESSFUL":
      return { kind: "DELIVERED", delivery: o };
    case "PENDING":
      return { kind: "INCONCLUSIVE", status: "PENDING", detail: "pending" };
    case "REJECTED":
      return { kind: "INCONCLUSIVE", status: "UNKNOWN", detail: `rejected:${o.reason}` };
    case "UNKNOWN":
      return { kind: "INCONCLUSIVE", status: "UNKNOWN", detail: o.reason };
  }
}

export function fromQuery(o: QueryOutcome, submittedAt: Date | null, now: Date): Resolution {
  switch (o.status) {
    case "SUCCESSFUL":
      return { kind: "DELIVERED", delivery: o };
    case "FAILED":
      return { kind: "FAILED", code: "SUPPLIER_FAILED", detail: o.message };
    case "NOT_FOUND":
      // Only after a safe delay does "not found" mean "never happened".
      if (submittedAt && now.getTime() - submittedAt.getTime() >= NOT_FOUND_GRACE_MS) {
        return { kind: "FAILED", code: "SUPPLIER_NOT_FOUND", detail: "not found at supplier" };
      }
      return { kind: "INCONCLUSIVE", status: "SUBMITTED", detail: "not_found_yet" };
    case "PENDING":
      return { kind: "INCONCLUSIVE", status: "PENDING", detail: "pending" };
    case "UNKNOWN":
      return { kind: "INCONCLUSIVE", status: "UNKNOWN", detail: o.reason };
  }
}

/** Apply a resolution to an attempt and its order. Idempotent and race-safe. */
export async function applyOutcome(
  d: Pick<OrderDeps, "db" | "now">,
  attemptId: string,
  r: Resolution,
  source: "submit" | "worker",
): Promise<void> {
  const now = d.now();
  await inMoneyTransaction(d.db, async (tx) => {
    const [pt] = await tx.select().from(providerTransactions).where(eq(providerTransactions.id, attemptId)).for("update");
    if (!pt) throw new Error(`attempt ${attemptId} not found`);
    if (pt.status === "SUCCESSFUL" || pt.status === "FAILED") return; // already resolved
    const [order] = await tx.select().from(orders).where(eq(orders.id, pt.orderId)).for("update");
    if (!order) throw new Error("order missing");
    const snap = order.productSnapshot as Snapshot;
    const actorType = source === "worker" ? ("WORKER" as const) : ("SYSTEM" as const);

    if (r.kind === "DELIVERED") {
      const cost = r.delivery.chargedKobo ?? order.expectedCostKobo ?? 0n;
      await settleOrder(tx, { orderId: order.id, providerCode: snap.providerCode, costKobo: cost, actorType });
      await tx
        .update(providerTransactions)
        .set({
          status: "SUCCESSFUL",
          providerTransactionRef: r.delivery.providerTransactionId,
          actualCostKobo: r.delivery.chargedKobo,
          providerStatusRaw: "delivered",
          responsePayload: { units: r.delivery.units, tokenIssued: Boolean(r.delivery.token) },
          lastCheckedAt: now,
          nextCheckAt: null,
          resolvedAt: now,
        })
        .where(eq(providerTransactions.id, pt.id));
      await tx
        .update(orders)
        .set({
          status: "SUCCESSFUL",
          completedAt: now,
          failureCode: null,
          failureMessage: null,
          tokenCiphertext: r.delivery.token ? encryptField(r.delivery.token, order.id) : null,
          electricityUnits: r.delivery.units,
        })
        .where(eq(orders.id, order.id));
      await addEvent(tx, order.id, order.status, "SUCCESSFUL", "order.delivered", { actorType });
      await notify(tx, order.userId, `order.successful:${order.id}`, "Purchase successful", `${snap.name} for ${maskDestination(order.serviceType, order.destination)} was successful.`, { orderId: order.id });
      return;
    }

    if (r.kind === "FAILED") {
      await reverseOrderHold(tx, { orderId: order.id, reason: r.code, actorType });
      await tx
        .update(providerTransactions)
        .set({ status: "FAILED", providerStatusRaw: (r.detail ?? r.code).slice(0, 200), lastCheckedAt: now, nextCheckAt: null, resolvedAt: now })
        .where(eq(providerTransactions.id, pt.id));
      await tx
        .update(orders)
        .set({ status: "FAILED", completedAt: now, failureCode: r.code, failureMessage: FAILURE_MESSAGES[r.code]! })
        .where(eq(orders.id, order.id));
      await addEvent(tx, order.id, order.status, "FAILED", "order.failed", { actorType, data: { code: r.code } });
      await notify(tx, order.userId, `order.failed:${order.id}`, "Purchase failed — money returned", `${snap.name} could not be completed. Your money has been returned to your wallet.`, { orderId: order.id });
      return;
    }

    // Inconclusive: schedule the next status query. Never re-purchase.
    const checks = source === "worker" ? pt.checkCount + 1 : pt.checkCount;
    const flag = checks >= FLAG_AFTER_CHECKS && order.status !== "RECONCILIATION_REQUIRED";
    await tx
      .update(providerTransactions)
      .set({
        status: r.status,
        providerStatusRaw: r.detail.slice(0, 200),
        checkCount: checks,
        lastCheckedAt: source === "worker" ? now : pt.lastCheckedAt,
        nextCheckAt: new Date(now.getTime() + nextCheckDelayMs(checks)),
      })
      .where(eq(providerTransactions.id, pt.id));

    const nextStatus = flag || order.status === "RECONCILIATION_REQUIRED" ? "RECONCILIATION_REQUIRED" : "PENDING";
    if (order.status !== nextStatus) {
      await tx.update(orders).set({ status: nextStatus }).where(eq(orders.id, order.id));
      await addEvent(tx, order.id, order.status, nextStatus, flag ? "order.flagged" : "order.pending", { actorType, data: { detail: r.detail } });
    }
    if (flag) {
      await tx.insert(reconciliationRecords).values({
        kind: "PROVIDER_ORDER",
        subjectType: "order",
        subjectId: order.id,
        status: "MISMATCH",
        expected: { reference: pt.requestReference, amountKobo: order.amountKobo.toString() },
        actual: { lastResult: r.detail, checks },
      });
      logger.error("order needs manual reconciliation", { orderId: order.id, checks });
    }
  });
}

// ─── Quotes ─────────────────────────────────────────────────────────────────

async function expireQuote(db: Database | DbTransaction, orderId: string) {
  const expired = await db
    .update(orders)
    .set({ status: "EXPIRED" })
    .where(and(eq(orders.id, orderId), eq(orders.status, "QUOTED")))
    .returning({ id: orders.id });
  if (expired.length) await addEvent(db, orderId, "QUOTED", "EXPIRED", "order.expired");
}

/** Expire quotes past their deadline (no money ever moved for these). */
export async function expireStaleQuotes(db: Database, now: Date, limit = 500): Promise<number> {
  const rows = await db
    .update(orders)
    .set({ status: "EXPIRED" })
    .where(
      inArray(
        orders.id,
        db
          .select({ id: orders.id })
          .from(orders)
          .where(and(eq(orders.status, "QUOTED"), lt(orders.quoteExpiresAt, now)))
          .limit(limit),
      ),
    )
    .returning({ id: orders.id });
  if (rows.length) {
    await db.insert(orderEvents).values(
      rows.map((r) => ({ orderId: r.id, fromStatus: "QUOTED" as const, toStatus: "EXPIRED" as const, eventType: "order.expired", actorType: "WORKER" as const })),
    );
  }
  return rows.length;
}

/** For tests and reports. */
export async function countAttempts(db: DbExecutor, orderId: string): Promise<number> {
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(providerTransactions).where(eq(providerTransactions.orderId, orderId));
  return r?.n ?? 0;
}
