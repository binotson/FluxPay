/**
 * Purchases end to end through the HTTP handlers and the worker, on PGlite
 * with production migrations, against a SIMULATED supplier.
 */
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { POST as approve } from "@/app/api/v1/admin/refunds/[id]/approve/route";
import { POST as reject } from "@/app/api/v1/admin/refunds/[id]/reject/route";
import { GET as adminRefunds } from "@/app/api/v1/admin/refunds/route";
import { POST as createSession } from "@/app/api/v1/auth/session/route";
import { POST as confirmRoute } from "@/app/api/v1/orders/[id]/confirm/route";
import { POST as refundRequest } from "@/app/api/v1/orders/[id]/refund-request/route";
import { GET as getOrder } from "@/app/api/v1/orders/[id]/route";
import { POST as quoteRoute } from "@/app/api/v1/orders/quote/route";
import { GET as listOrders } from "@/app/api/v1/orders/route";
import { POST as vtuWebhook } from "@/app/api/v1/webhooks/vtu/route";
import { overrideDeps, resetDeps } from "@/server/container";
import { notifications, orders, providerTransactions, reconciliationRecords, users } from "@/server/db/schema";
import type { Database } from "@/server/db/types";
import { verifyLedger } from "@/server/services/ledger/verify";
import { orderWorkerTick } from "@/server/services/orders/reconciliation";
import { createTestDatabase, type TestDatabase } from "../db/test-database";
import { call, callWithParams, sessionCookieFrom } from "../support/api";
import { FakeIdentityProvider } from "../support/fake-identity";
import { signedVtuWebhook, SimulatedVtuProvider } from "../support/fake-vtu";
import { standardCatalogue } from "../support/order-fixtures";
import { balanceByCode, fund, query, walletBalance } from "../support/money-fixtures";

let tdb: TestDatabase;
let db: Database;
let idp: FakeIdentityProvider;
let vtu: SimulatedVtuProvider;
let clock: Date;
let n = 0;
let keyN = 0;

const minutes = (m: number) => (clock = new Date(clock.getTime() + m * 60_000));
const newKey = () => `test-idempotency-key-${++keyN}-${Date.now()}`;

async function customer(opts: { verified?: boolean; fundKobo?: bigint; role?: "ADMIN"; mfa?: boolean } = {}) {
  n += 1;
  const uid = `ord-${n}`;
  idp.addUser({ uid, email: `ord${n}@test.invalid`, emailVerified: opts.verified ?? true });
  const r = await call(createSession, "POST", "/api/v1/auth/session", { body: { idToken: idp.issueIdToken(uid, { authTime: Math.floor(clock.getTime() / 1000) }) }, ip: `198.19.0.${n}` });
  const [u] = await db.select({ id: users.id }).from(users).where(eq(users.firebaseUid, uid));
  if (opts.role) await db.update(users).set({ role: opts.role, mfaEnabled: opts.mfa ?? false }).where(eq(users.id, u!.id));
  if (opts.fundKobo) await fund(db, u!.id, opts.fundKobo);
  return { cookie: sessionCookieFrom(r.res)!, userId: u!.id };
}

async function quote(cookie: string, body: Record<string, unknown>) {
  return call(quoteRoute, "POST", "/api/v1/orders/quote", { cookie, body });
}

async function confirm(cookie: string, orderId: string, key: string | null = newKey()) {
  return callWithParams(confirmRoute, { id: orderId }, "POST", `/api/v1/orders/${orderId}/confirm`, {
    cookie,
    headers: key ? { "idempotency-key": key } : {},
  });
}

async function order(cookie: string, id: string) {
  return (await callWithParams(getOrder, { id }, "GET", `/api/v1/orders/${id}`, { cookie })).json.data;
}

async function attemptFor(orderId: string) {
  const [pt] = await db.select().from(providerTransactions).where(eq(providerTransactions.orderId, orderId));
  return pt!;
}

const tick = () => orderWorkerTick({ db, vtu, now: () => clock });

beforeAll(async () => {
  tdb = await createTestDatabase();
  db = tdb.db as unknown as Database;
  idp = new FakeIdentityProvider();
  vtu = new SimulatedVtuProvider();
  clock = new Date("2026-11-29T10:00:00Z");
  overrideDeps({ db, identity: idp, vtu, now: () => clock });
  const admin = await customer({ role: "ADMIN", mfa: true });
  await standardCatalogue(db, vtu, admin.userId);
});

afterAll(async () => {
  resetDeps();
  await tdb.client.close();
});

beforeEach(() => {
  vtu.purchaseOutcomes.clear();
  vtu.queryOutcomes.clear();
  overrideDeps({ db, identity: idp, vtu, now: () => clock });
});

describe("quotes", () => {
  it("prices a product without moving money, and validates the destination", async () => {
    const c = await customer({ fundKobo: 100_000n });
    expect((await call(quoteRoute, "POST", "/x", { body: { productSlug: "mtn-1gb", destination: "08031234567" } })).status).toBe(401);

    const q = await quote(c.cookie, { productSlug: "mtn-1gb", destination: "0803 123 4567" });
    expect(q.status).toBe(201);
    expect(q.json.data).toMatchObject({
      status: "QUOTED",
      serviceType: "DATA",
      productName: "MTN 1GB 30 days",
      provider: "MTN",
      destination: "+2348031234567",
      amountKobo: "55000",
    });
    expect(new Date(q.json.data.quoteExpiresAt).getTime() - clock.getTime()).toBe(5 * 60_000);
    expect(await walletBalance(db, c.userId)).toBe(100_000n);
    expect(JSON.stringify(q.json)).not.toMatch(/mtn_data|PAYBETA|supplierMeta|cost/i);
  });

  it("rejects bad input with clear messages", async () => {
    const c = await customer();
    const cases: [Record<string, unknown>, number, RegExp | string][] = [
      [{ productSlug: "nope", destination: "08031234567" }, 404, "PRODUCT_UNAVAILABLE"],
      [{ productSlug: "mtn-1gb", destination: "12345678" }, 400, /phone number/],
      [{ productSlug: "mtn-1gb", destination: "08031234567", amountKobo: "100" }, 400, /fixed price/],
      [{ productSlug: "mtn-airtime", destination: "08031234567" }, 400, /Choose an amount/],
      [{ productSlug: "mtn-airtime", destination: "08031234567", amountKobo: "4900" }, 400, /between ₦50 and ₦50000/],
      [{ productSlug: "mtn-airtime", destination: "08031234567", amountKobo: "10050" }, 400, /whole-naira/],
      [{ productSlug: "ikeja-prepaid", destination: "10428776010", amountKobo: "200000" }, 400, /prepaid or postpaid/],
      [{ productSlug: "gotv-supa", destination: "ABCDEFGH" }, 400, /smartcard/],
      [{ productSlug: "mtn-1gb", destination: "08031234567", userId: "x" }, 400, "VALIDATION_FAILED"],
    ];
    for (const [body, status, expected] of cases) {
      const r = await quote(c.cookie, body);
      expect(r.status, JSON.stringify(body)).toBe(status);
      if (typeof expected === "string") expect(r.json.error?.code).toBe(expected);
      else expect(r.json.error?.message).toMatch(expected);
    }
  });

  it("verifies smartcards and meters with the provider", async () => {
    const c = await customer();
    const tv = await quote(c.cookie, { productSlug: "gotv-supa", destination: "8072916698" });
    expect(tv.json.data).toMatchObject({ verifiedCustomerName: "SIMULATED CUSTOMER", amountKobo: "650000" });
    const power = await quote(c.cookie, { productSlug: "ikeja-prepaid", destination: "10428776010", amountKobo: "200000", meterType: "PREPAID" });
    expect(power.json.data).toMatchObject({ verifiedCustomerName: "SIMULATED CUSTOMER", meterType: "PREPAID", amountKobo: "200000" });
  });
});

describe("confirming a purchase", () => {
  it("requires a verified email and an idempotency key", async () => {
    const unverified = await customer({ verified: false, fundKobo: 100_000n });
    const q = await quote(unverified.cookie, { productSlug: "mtn-1gb", destination: "08031234567" });
    expect((await confirm(unverified.cookie, q.json.data.id)).json.error?.code).toBe("EMAIL_NOT_VERIFIED");

    const c = await customer({ fundKobo: 100_000n });
    const q2 = await quote(c.cookie, { productSlug: "mtn-1gb", destination: "08031234567" });
    expect((await confirm(c.cookie, q2.json.data.id, null)).status).toBe(400);
    expect((await confirm(c.cookie, q2.json.data.id, "short")).status).toBe(400);
  });

  it("buys, settles at the supplier's actual charge, and debits the wallet once", async () => {
    const revenue = await balanceByCode(db, "system:sales_revenue");
    const c = await customer({ fundKobo: 200_000n });
    const q = await quote(c.cookie, { productSlug: "mtn-1gb", destination: "08031234567" });
    const key = newKey();
    // The supplier charged ₦490 (commission), not the listed ₦500.
    const r = await confirm(c.cookie, q.json.data.id, key);
    expect(r.status).toBe(200);
    expect(r.json.data).toMatchObject({ status: "SUCCESSFUL", amountKobo: "55000", message: null });
    expect(await walletBalance(db, c.userId)).toBe(145_000n);
    expect(await balanceByCode(db, "system:sales_revenue")).toBe(revenue + 55_000n);

    const pt = await attemptFor(q.json.data.id);
    expect(pt).toMatchObject({ status: "SUCCESSFUL", attemptNumber: 1 });
    expect(pt.requestReference).toMatch(/^FXPV\d{8}[A-Z0-9]{10}$/);
    const sent = vtu.purchases.find((p) => p.reference === pt.requestReference)!;
    // The supplier is sent its own ₦500 package price, never our ₦550 retail price.
    expect(sent).toMatchObject({ serviceType: "DATA", destination: "+2348031234567", amountKobo: 50_000n, product: { meta: { service: "mtn_data", code: "1GB" } } });

    // Same key again: same order, no second purchase or charge.
    const purchasesBefore = vtu.purchases.length;
    const again = await confirm(c.cookie, q.json.data.id, key);
    expect(again.json.data.status).toBe("SUCCESSFUL");
    expect(vtu.purchases.length).toBe(purchasesBefore);
    expect(await walletBalance(db, c.userId)).toBe(145_000n);
    // A different key cannot confirm it again either.
    expect((await confirm(c.cookie, q.json.data.id)).status).toBe(409);

    const [note] = await db.select().from(notifications).where(eq(notifications.userId, c.userId));
    expect(note).toMatchObject({ title: "Purchase successful", channel: "IN_APP" });
  });

  it("stops an identical airtime top-up within 5 minutes (the supplier would refuse it), before any money moves", async () => {
    const c = await customer({ fundKobo: 100_000n });
    const body = { productSlug: "mtn-airtime", destination: "08031234567", amountKobo: "20000" };
    const first = await quote(c.cookie, body);
    expect((await confirm(c.cookie, first.json.data.id)).json.data.status).toBe("SUCCESSFUL");
    const purchases = vtu.purchases.length;

    const again = await quote(c.cookie, { ...body, destination: "0803 123 4567" }); // same number, other spelling
    expect(again.status).toBe(409);
    expect(again.json.error).toMatchObject({ code: "DUPLICATE_PURCHASE" });
    expect(again.json.error?.message).toMatch(/5 minutes/);
    expect(vtu.purchases.length).toBe(purchases);
    expect(await walletBalance(db, c.userId)).toBe(80_000n);

    // A different amount is fine, and so is the same one after the window.
    expect((await quote(c.cookie, { ...body, amountKobo: "30000" })).status).toBe(201);
    minutes(6);
    expect((await quote(c.cookie, body)).status).toBe(201);
  });

  it("refuses when the wallet is short, and nothing moves", async () => {
    const c = await customer({ fundKobo: 50_000n });
    const q = await quote(c.cookie, { productSlug: "mtn-1gb", destination: "08031234567" });
    const r = await confirm(c.cookie, q.json.data.id);
    expect(r.status).toBe(409);
    expect(r.json.error?.code).toBe("INSUFFICIENT_FUNDS");
    expect((await order(c.cookie, q.json.data.id)).status).toBe("QUOTED");
    expect(await walletBalance(db, c.userId)).toBe(50_000n);
    const [cnt] = await query<{ n: number }>(db, sql`SELECT count(*)::int AS n FROM provider_transactions WHERE order_id = ${q.json.data.id}`);
    expect(cnt!.n).toBe(0);
  });

  it("refuses expired quotes and changed prices", async () => {
    const c = await customer({ fundKobo: 500_000n });
    const q = await quote(c.cookie, { productSlug: "mtn-1gb", destination: "08031234567" });
    minutes(6);
    const r = await confirm(c.cookie, q.json.data.id);
    expect(r.json.error?.code).toBe("QUOTE_EXPIRED");
    expect((await order(c.cookie, q.json.data.id)).status).toBe("EXPIRED");

    const q2 = await quote(c.cookie, { productSlug: "mtn-1gb", destination: "08031234567" });
    vtu.catalogue.products.find((p) => p.code === "mtn_data:1GB")!.costKobo = 60_000n; // supplier price rise
    const { syncSupplierCatalogue } = await import("@/server/services/catalogue/supplier-sync");
    await syncSupplierCatalogue(db, vtu, clock);
    const r2 = await confirm(c.cookie, q2.json.data.id);
    expect(r2.json.error?.code).toBe("PRICE_CHANGED");
    expect(await walletBalance(db, c.userId)).toBe(500_000n);
    vtu.catalogue.products.find((p) => p.code === "mtn_data:1GB")!.costKobo = 50_000n;
    await syncSupplierCatalogue(db, vtu, clock);
  });

  it("delivers electricity tokens encrypted at rest, readable only by the owner", async () => {
    const c = await customer({ fundKobo: 300_000n });
    const q = await quote(c.cookie, { productSlug: "ikeja-prepaid", destination: "10428776010", amountKobo: "200000", meterType: "PREPAID" });
    const r = await confirm(c.cookie, q.json.data.id);
    expect(r.json.data).toMatchObject({ status: "SUCCESSFUL", token: "1111-2222-3333-4444-5555", units: "10.5", destination: "10428776010" });

    const [row] = await db.select().from(orders).where(eq(orders.id, q.json.data.id));
    expect(row!.tokenCiphertext).toMatch(/^v1:/);
    expect(row!.tokenCiphertext).not.toContain("1111-2222");

    const list = (await call(listOrders, "GET", "/api/v1/orders", { cookie: c.cookie })).json.data;
    expect(list.orders[0]).toMatchObject({ token: null, destination: "*******6010" });

    const other = await customer();
    expect((await callWithParams(getOrder, { id: q.json.data.id }, "GET", "/x", { cookie: other.cookie })).status).toBe(404);
  });
});

describe("uncertain outcomes (the money stays safe)", () => {
  async function pendingOrder(outcome: Parameters<SimulatedVtuProvider["purchaseOutcomes"]["set"]>[1]) {
    const c = await customer({ fundKobo: 100_000n });
    const q = await quote(c.cookie, { productSlug: "mtn-airtime", destination: "08031234567", amountKobo: "50000" });
    const orig = vtu.purchase.bind(vtu);
    vtu.purchase = async (input) => {
      vtu.purchaseOutcomes.set(input.reference, outcome);
      vtu.purchase = orig;
      return orig(input);
    };
    const r = await confirm(c.cookie, q.json.data.id);
    return { c, orderId: q.json.data.id as string, status: r.json.data.status as string, reference: (await attemptFor(q.json.data.id)).requestReference };
  }

  it("a timeout keeps the money in escrow, then settles when the supplier confirms", async () => {
    const escrow = await balanceByCode(db, "system:purchase_escrow");
    const { c, orderId, status, reference } = await pendingOrder({ status: "UNKNOWN", reason: "network" });
    expect(status).toBe("PENDING");
    expect(await walletBalance(db, c.userId)).toBe(50_000n);
    expect(await balanceByCode(db, "system:purchase_escrow")).toBe(escrow + 50_000n);
    expect((await order(c.cookie, orderId)).message).toMatch(/being confirmed/);

    // Not due yet: no query.
    await tick();
    expect((await attemptFor(orderId)).checkCount).toBe(0);

    minutes(2);
    vtu.queryOutcomes.set(reference, { status: "PENDING" });
    expect((await tick()).checks).toMatchObject({ checked: 1, inconclusive: 1 });
    expect((await attemptFor(orderId)).checkCount).toBe(1);

    minutes(3);
    vtu.queryOutcomes.set(reference, { status: "SUCCESSFUL", providerTransactionId: "SIM-OK", chargedKobo: 48_500n, token: null, units: null });
    expect((await tick()).checks.delivered).toBe(1);
    expect((await order(c.cookie, orderId)).status).toBe("SUCCESSFUL");
    expect(await balanceByCode(db, "system:purchase_escrow")).toBe(escrow);
    expect(vtu.purchases.filter((p) => p.reference === reference)).toHaveLength(1);
  });

  it("an explicit rejection is only refunded after the supplier confirms it failed", async () => {
    const { c, orderId, status, reference } = await pendingOrder({ status: "REJECTED", reason: "FAILED", message: "Transaction failed" });
    expect(status).toBe("PENDING");
    expect(await walletBalance(db, c.userId)).toBe(50_000n);

    minutes(2);
    vtu.queryOutcomes.set(reference, { status: "FAILED", message: "Transaction failed" });
    expect((await tick()).checks.failed).toBe(1);
    const o = await order(c.cookie, orderId);
    expect(o).toMatchObject({ status: "FAILED", message: expect.stringMatching(/returned to your wallet/) });
    expect(await walletBalance(db, c.userId)).toBe(100_000n);
  });

  it("'not found' only counts as failed after the grace period", async () => {
    const { c, orderId, reference } = await pendingOrder({ status: "UNKNOWN", reason: "http_502" });
    minutes(2);
    vtu.queryOutcomes.set(reference, { status: "NOT_FOUND" });
    await tick();
    expect((await order(c.cookie, orderId)).status).toBe("PENDING");
    expect(await walletBalance(db, c.userId)).toBe(50_000n);

    minutes(9);
    await tick();
    expect((await order(c.cookie, orderId)).status).toBe("FAILED");
    expect(await walletBalance(db, c.userId)).toBe(100_000n);
  });

  it("flags long-unresolved purchases for staff, and still resolves them later", async () => {
    const { c, orderId, reference } = await pendingOrder({ status: "PENDING", providerTransactionId: null });
    vtu.queryOutcomes.set(reference, { status: "PENDING" });
    for (let i = 0; i < 10; i++) {
      minutes(361);
      await tick();
    }
    expect((await order(c.cookie, orderId)).status).toBe("RECONCILIATION_REQUIRED");
    const recs = await db.select().from(reconciliationRecords).where(eq(reconciliationRecords.subjectId, orderId));
    expect(recs).toHaveLength(1);
    expect(await walletBalance(db, c.userId)).toBe(50_000n); // never auto-refunded

    minutes(361);
    vtu.queryOutcomes.set(reference, { status: "SUCCESSFUL", providerTransactionId: "LATE", chargedKobo: 48_500n, token: null, units: null });
    await tick();
    expect((await order(c.cookie, orderId)).status).toBe("SUCCESSFUL");
  });

  it("a signed supplier webhook brings the next check forward (its body is not trusted)", async () => {
    const { c, orderId, reference } = await pendingOrder({ status: "PENDING", providerTransactionId: null });
    // The body claims success, but the supplier's query still says pending.
    vtu.queryOutcomes.set(reference, { status: "PENDING" });
    const hook = signedVtuWebhook("transaction.successful", { reference, status: "SUCCESSFUL" });
    await call(vtuWebhook, "POST", "/x", { origin: null, headers: { Signature: hook.signature }, rawBody: hook.body });

    const t = await tick(); // not yet due by schedule, but the webhook made it due
    expect(t.webhooks.processed).toBe(1);
    expect(t.checks.checked).toBe(1);
    expect((await order(c.cookie, orderId)).status).toBe("PENDING");
  });
});

describe("order history", () => {
  it("lists only the user's own purchases (not unconfirmed quotes), newest first, with paging", async () => {
    const c = await customer({ fundKobo: 1_000_000n });
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      minutes(1);
      // Different amounts: identical top-ups within 5 minutes are refused (supplier rule).
      const q = await quote(c.cookie, { productSlug: "mtn-airtime", destination: "08031234567", amountKobo: String(10_000 + i * 1_000) });
      await confirm(c.cookie, q.json.data.id);
      ids.push(q.json.data.id);
    }
    await quote(c.cookie, { productSlug: "mtn-airtime", destination: "08031234567", amountKobo: "10000" }); // never confirmed

    const first = (await call(listOrders, "GET", "/api/v1/orders?limit=2", { cookie: c.cookie })).json.data;
    expect(first.orders.map((o: { id: string }) => o.id)).toEqual([ids[2], ids[1]]);
    expect(first.orders[0].destination).toBe("+234803****567");
    const second = (await call(listOrders, "GET", `/api/v1/orders?limit=2&cursor=${encodeURIComponent(first.nextCursor)}`, { cookie: c.cookie })).json.data;
    expect(second.orders.map((o: { id: string }) => o.id)).toEqual([ids[0]]);
    expect(second.nextCursor).toBeNull();
  });
});

describe("quote expiry", () => {
  it("the worker expires stale quotes", async () => {
    const c = await customer();
    const q = await quote(c.cookie, { productSlug: "mtn-1gb", destination: "08031234567" });
    minutes(6);
    expect((await tick()).quotesExpired).toBeGreaterThanOrEqual(1);
    expect((await order(c.cookie, q.json.data.id)).status).toBe("EXPIRED");
  });
});

describe("refunds after delivery", () => {
  async function delivered() {
    const c = await customer({ fundKobo: 100_000n });
    const q = await quote(c.cookie, { productSlug: "mtn-airtime", destination: "08031234567", amountKobo: "20000" });
    await confirm(c.cookie, q.json.data.id);
    return { c, orderId: q.json.data.id as string };
  }

  it("customer requests, admin approves: money back to the wallet, once", async () => {
    const { c, orderId } = await delivered();
    expect(await walletBalance(db, c.userId)).toBe(80_000n);
    const req = await callWithParams(refundRequest, { id: orderId }, "POST", "/x", { cookie: c.cookie, body: { reason: "Airtime never arrived on my line" } });
    expect(req.status).toBe(201);
    expect(req.json.data).toMatchObject({ status: "REFUND_PENDING", refund: { status: "REQUESTED" } });
    expect((await callWithParams(refundRequest, { id: orderId }, "POST", "/x", { cookie: c.cookie, body: { reason: "Asking a second time" } })).status).toBe(409);

    // Customers and admins without MFA cannot approve.
    expect((await call(adminRefunds, "GET", "/x", { cookie: c.cookie })).status).toBe(403);
    const noMfa = await customer({ role: "ADMIN", mfa: false });
    const [refundRow] = (await call(adminRefunds, "GET", "/x?status=REQUESTED", { cookie: (await customer({ role: "ADMIN", mfa: true })).cookie })).json.data.filter(
      (r: { orderId: string }) => r.orderId === orderId,
    );
    expect((await callWithParams(approve, { id: refundRow.id }, "POST", "/x", { cookie: noMfa.cookie, body: { reason: "approve it" } })).status).toBe(403);

    const admin = await customer({ role: "ADMIN", mfa: true });
    const ok = await callWithParams(approve, { id: refundRow.id }, "POST", "/x", { cookie: admin.cookie, body: { reason: "confirmed with supplier" } });
    expect(ok.status).toBe(200);
    expect(await walletBalance(db, c.userId)).toBe(100_000n);
    expect((await order(c.cookie, orderId))).toMatchObject({ status: "REFUNDED", refund: { status: "PROCESSED" } });
    expect((await callWithParams(approve, { id: refundRow.id }, "POST", "/x", { cookie: admin.cookie, body: { reason: "approve twice" } })).status).toBe(409);
  });

  it("a rejected refund puts the order back to successful, with the reason", async () => {
    const { c, orderId } = await delivered();
    await callWithParams(refundRequest, { id: orderId }, "POST", "/x", { cookie: c.cookie, body: { reason: "I changed my mind about it" } });
    const admin = await customer({ role: "ADMIN", mfa: true });
    const [row] = (await call(adminRefunds, "GET", "/x", { cookie: admin.cookie })).json.data.filter((r: { orderId: string }) => r.orderId === orderId);
    await callWithParams(reject, { id: row.id }, "POST", "/x", { cookie: admin.cookie, body: { reason: "delivered, confirmed by network" } });
    expect(await order(c.cookie, orderId)).toMatchObject({ status: "SUCCESSFUL", refund: { status: "REJECTED", rejectionReason: "delivered, confirmed by network" } });
    expect(await walletBalance(db, c.userId)).toBe(80_000n);
  });

  it("refuses refunds for orders that were not delivered", async () => {
    const c = await customer();
    const q = await quote(c.cookie, { productSlug: "mtn-1gb", destination: "08031234567" });
    expect((await callWithParams(refundRequest, { id: q.json.data.id }, "POST", "/x", { cookie: c.cookie, body: { reason: "this was never bought" } })).status).toBe(409);
  });
});

describe("ledger", () => {
  it("is consistent after every scenario above", async () => {
    expect((await verifyLedger(db)).issues).toEqual([]);
  });
});
