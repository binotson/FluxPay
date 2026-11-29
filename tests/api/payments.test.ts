/**
 * Wallet funding end to end through the HTTP handlers, on PGlite with
 * production migrations, against a SIMULATED gateway (tests/support/fake-payments).
 */
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { POST as createSession } from "@/app/api/v1/auth/session/route";
import { POST as confirm } from "@/app/api/v1/payments/funding/[reference]/confirm/route";
import { POST as startFunding } from "@/app/api/v1/payments/funding/route";
import { POST as webhook } from "@/app/api/v1/webhooks/paystack/route";
import { overrideDeps, resetDeps } from "@/server/container";
import { paymentTransactions, paymentWebhookEvents, users } from "@/server/db/schema";
import type { Database } from "@/server/db/types";
import { GatewayError } from "@/server/integrations/payments/payment-provider";
import { verifyLedger } from "@/server/services/ledger/verify";
import { reconcilePendingPayments } from "@/server/services/payments/funding-service";
import { createTestDatabase, type TestDatabase } from "../db/test-database";
import { call, callWithParams, sessionCookieFrom } from "../support/api";
import { FakeIdentityProvider } from "../support/fake-identity";
import { FakePaymentProvider, signedWebhook } from "../support/fake-payments";
import { balanceByCode, query, walletBalance } from "../support/money-fixtures";

let tdb: TestDatabase;
let db: Database;
let idp: FakeIdentityProvider;
let gateway: FakePaymentProvider;
let clock: Date;
let n = 0;

async function customer(opts: { verified?: boolean } = {}) {
  n += 1;
  const uid = `pay-${n}`;
  idp.addUser({ uid, email: `pay${n}@test.invalid`, emailVerified: opts.verified ?? true });
  const r = await call(createSession, "POST", "/api/v1/auth/session", { body: { idToken: idp.issueIdToken(uid) }, ip: `198.18.0.${n}` });
  const [u] = await db.select({ id: users.id }).from(users).where(eq(users.firebaseUid, uid));
  return { cookie: sessionCookieFrom(r.res)!, userId: u!.id };
}

async function start(cookie: string, amountKobo: unknown = "250000") {
  return call(startFunding, "POST", "/api/v1/payments/funding", { cookie, body: { amountKobo } });
}

async function confirmAs(cookie: string, reference: string) {
  return callWithParams(confirm, { reference }, "POST", `/api/v1/payments/funding/${reference}/confirm`, { cookie });
}

async function sendWebhook(body: string, signature: string | null) {
  return call(webhook, "POST", "/api/v1/webhooks/paystack", {
    origin: null,
    headers: { "content-type": "application/json", ...(signature ? { "x-paystack-signature": signature } : {}) },
    body: undefined,
    rawBody: body,
  });
}

async function payment(reference: string) {
  const [p] = await db.select().from(paymentTransactions).where(eq(paymentTransactions.reference, reference));
  return p!;
}

beforeAll(async () => {
  tdb = await createTestDatabase();
  db = tdb.db as unknown as Database;
});

afterAll(async () => {
  resetDeps();
  await tdb.client.close();
});

beforeEach(() => {
  idp = new FakeIdentityProvider();
  gateway = new FakePaymentProvider();
  clock = new Date("2026-11-29T10:00:00Z");
  overrideDeps({ db, identity: idp, payments: gateway, now: () => clock });
});

describe("starting a payment", () => {
  it("requires sign-in and a verified email", async () => {
    expect((await call(startFunding, "POST", "/x", { body: { amountKobo: "250000" } })).status).toBe(401);
    const unverified = await customer({ verified: false });
    const r = await start(unverified.cookie);
    expect(r.status).toBe(403);
    expect(r.json.error?.code).toBe("EMAIL_NOT_VERIFIED");
  });

  it("creates a PENDING payment and returns the gateway checkout URL", async () => {
    const c = await customer();
    const r = await start(c.cookie, "250000");
    expect(r.status).toBe(201);
    expect(r.json.data.authorizationUrl).toMatch(/^https:\/\//);
    expect(r.json.data.reference).toMatch(/^FXP-FUND-20261129-[A-Z0-9]{10}$/);

    const p = await payment(r.json.data.reference);
    expect(p).toMatchObject({ userId: c.userId, status: "PENDING", environment: "TEST", amountKobo: 250_000n, provider: "PAYSTACK" });
    expect(gateway.initialized[0]).toMatchObject({
      amountKobo: 250_000n,
      email: expect.stringMatching(/@test\.invalid$/),
      callbackUrl: "http://localhost:3000/wallet/funding/complete",
    });
    // Nothing is credited until the gateway confirms.
    expect(await walletBalance(db, c.userId)).toBe(0n);
  });

  it("validates the amount strictly", async () => {
    const c = await customer();
    for (const amountKobo of [250000, "2500.00", "-100", "9999", "50000100", "10050", "abc"]) {
      const r = await start(c.cookie, amountKobo);
      expect(r.status, String(amountKobo)).toBe(400);
    }
    expect(gateway.initialized).toHaveLength(0);
  });

  it("refuses frozen wallets and unconfigured gateways", async () => {
    const c = await customer();
    await db.execute(sql`UPDATE wallets SET status = 'FROZEN' WHERE user_id = ${c.userId}`);
    expect((await start(c.cookie)).json.error?.code).toBe("WALLET_UNAVAILABLE");

    const d = await customer();
    gateway.configured = false;
    const r = await start(d.cookie);
    expect(r.status).toBe(503);
  });

  it("marks the payment FAILED if the gateway cannot start it", async () => {
    const c = await customer();
    gateway.failInitialize = new GatewayError("down", "UNAVAILABLE");
    const r = await start(c.cookie);
    expect(r.status).toBe(503);
    const [p] = await db.select().from(paymentTransactions).where(eq(paymentTransactions.userId, c.userId));
    expect(p).toMatchObject({ status: "FAILED", failureReason: "init_unavailable" });
  });
});

describe("confirming after checkout", () => {
  it("credits the wallet once the gateway confirms, and records the fee", async () => {
    const fees = await balanceByCode(db, "system:payment_fees");
    const clearing = await balanceByCode(db, "system:paystack_clearing");
    const c = await customer();
    const { reference } = (await start(c.cookie, "250000")).json.data;

    // Customer returns before paying: still pending, nothing credited.
    let r = await confirmAs(c.cookie, reference);
    expect(r.json.data).toMatchObject({ status: "PENDING", credited: false });

    gateway.settle(reference, { status: "SUCCESSFUL", feeKobo: 3_750n });
    r = await confirmAs(c.cookie, reference);
    expect(r.status).toBe(200);
    expect(r.json.data).toEqual({ reference, status: "SUCCESSFUL", amountKobo: "250000", credited: true, message: null });

    expect(await walletBalance(db, c.userId)).toBe(250_000n);
    expect(await balanceByCode(db, "system:payment_fees")).toBe(fees + 3_750n);
    expect(await balanceByCode(db, "system:paystack_clearing")).toBe(clearing + 246_250n);
    expect(await payment(reference)).toMatchObject({ feeKobo: 3_750n, channel: "card", providerTransactionId: `sim_${reference}` });

    // Repeating is harmless and does not call the gateway again.
    const callsBefore = gateway.verifyCalls.length;
    r = await confirmAs(c.cookie, reference);
    expect(r.json.data.credited).toBe(true);
    expect(gateway.verifyCalls.length).toBe(callsBefore);
    expect(await walletBalance(db, c.userId)).toBe(250_000n);
  });

  it("keeps a fresh unpaid payment pending even though Paystack calls it 'abandoned'", async () => {
    const c = await customer();
    const { reference } = (await start(c.cookie)).json.data;
    gateway.settle(reference, { status: "ABANDONED" });
    expect((await confirmAs(c.cookie, reference)).json.data).toMatchObject({ status: "PENDING", credited: false });
    clock = new Date(clock.getTime() + 31 * 60_000);
    expect((await confirmAs(c.cookie, reference)).json.data).toMatchObject({ status: "ABANDONED", credited: false });
    // Paying later still credits it.
    gateway.settle(reference, { status: "SUCCESSFUL" });
    expect((await confirmAs(c.cookie, reference)).json.data).toMatchObject({ status: "SUCCESSFUL", credited: true });
  });

  it("does not credit failed payments", async () => {
    const c = await customer();
    const { reference } = (await start(c.cookie)).json.data;
    gateway.settle(reference, { status: "FAILED" });
    const r = await confirmAs(c.cookie, reference);
    expect(r.json.data).toMatchObject({ status: "FAILED", credited: false });
    expect(r.json.data.message).toMatch(/No money was added/);
    expect(await walletBalance(db, c.userId)).toBe(0n);
  });

  it("never credits when the gateway reports a different amount or currency", async () => {
    for (const record of [
      { status: "SUCCESSFUL" as const, amountKobo: 25_000n },
      { status: "SUCCESSFUL" as const, currency: "USD" },
    ]) {
      const c = await customer();
      const { reference } = (await start(c.cookie)).json.data;
      gateway.settle(reference, record);
      const r = await confirmAs(c.cookie, reference);
      expect(r.json.data).toMatchObject({ status: "FAILED", credited: false });
      expect(r.json.data.message).toMatch(/Our team has been alerted/);
      expect((await payment(reference)).failureReason).toBe("AMOUNT_MISMATCH");
      expect(await walletBalance(db, c.userId)).toBe(0n);
    }
  });

  it("keeps the payment pending when the gateway is unreachable", async () => {
    const c = await customer();
    const { reference } = (await start(c.cookie)).json.data;
    gateway.failVerify = new GatewayError("down", "UNAVAILABLE");
    expect((await confirmAs(c.cookie, reference)).status).toBe(503);
    expect((await payment(reference)).status).toBe("PENDING");
  });

  it("refuses to verify across test and live modes", async () => {
    const c = await customer();
    const { reference } = (await start(c.cookie)).json.data;
    gateway.settle(reference, { status: "SUCCESSFUL" });
    gateway.environment = "LIVE";
    expect((await confirmAs(c.cookie, reference)).status).toBe(503);
    expect(await walletBalance(db, c.userId)).toBe(0n);
  });

  it("hides other people's payments", async () => {
    const owner = await customer();
    const other = await customer();
    const { reference } = (await start(owner.cookie)).json.data;
    gateway.settle(reference, { status: "SUCCESSFUL" });
    expect((await confirmAs(other.cookie, reference)).status).toBe(404);
    expect((await confirmAs(other.cookie, "FXP-FUND-20261129-AAAAAAAAAA")).status).toBe(404);
    expect((await confirmAs(other.cookie, "not-a-reference")).status).toBe(404);
    expect(await walletBalance(db, owner.userId)).toBe(0n);
  });
});

describe("webhooks", () => {
  it("rejects bad signatures and stores nothing", async () => {
    const before = await db.select().from(paymentWebhookEvents);
    const { body } = signedWebhook("charge.success", { id: 1, reference: "FXP-FUND-20261129-AAAAAAAAAA" });
    expect((await sendWebhook(body, null)).status).toBe(401);
    expect((await sendWebhook(body, "0".repeat(128))).status).toBe(401);
    const forged = signedWebhook("charge.success", { id: 1, reference: "x" }, "sk_test_attacker");
    expect((await sendWebhook(forged.body, forged.signature)).status).toBe(401);
    expect(await db.select().from(paymentWebhookEvents)).toHaveLength(before.length);
  });

  it("credits a confirmed payment once, however many times the webhook arrives", async () => {
    const c = await customer();
    const { reference } = (await start(c.cookie, "500000")).json.data;
    gateway.settle(reference, { status: "SUCCESSFUL" });
    // The body claims a much larger amount: it must be ignored in favour of the API's answer.
    const hook = signedWebhook("charge.success", { id: 777001, reference, amount: 99_999_999, currency: "NGN", status: "success" });

    const first = await sendWebhook(hook.body, hook.signature);
    expect(first.status).toBe(200);
    expect(first.json.data.outcome).toBe("PROCESSED");
    expect(await walletBalance(db, c.userId)).toBe(500_000n);

    for (let i = 0; i < 3; i++) {
      expect((await sendWebhook(hook.body, hook.signature)).json.data.outcome).toBe("DUPLICATE");
    }
    expect(await walletBalance(db, c.userId)).toBe(500_000n);
    // A later redirect-back confirmation is also a no-op.
    expect((await confirmAs(c.cookie, reference)).json.data.credited).toBe(true);
    expect(await walletBalance(db, c.userId)).toBe(500_000n);
  });

  it("ignores other events and references that are not ours", async () => {
    const other = signedWebhook("transfer.success", { id: 9001, reference: "TRF_1" });
    expect((await sendWebhook(other.body, other.signature)).json.data.outcome).toBe("IGNORED");
    const foreign = signedWebhook("charge.success", { id: 9002, reference: "SOME-OTHER-APP-REF" });
    expect((await sendWebhook(foreign.body, foreign.signature)).json.data.outcome).toBe("IGNORED");
  });

  it("asks the gateway to retry when verification is temporarily impossible", async () => {
    const c = await customer();
    const { reference } = (await start(c.cookie)).json.data;
    gateway.settle(reference, { status: "SUCCESSFUL" });
    const hook = signedWebhook("charge.success", { id: 777002, reference });

    gateway.failVerify = new GatewayError("down", "UNAVAILABLE");
    expect((await sendWebhook(hook.body, hook.signature)).status).toBe(503);
    const [ev] = await db.select().from(paymentWebhookEvents).where(eq(paymentWebhookEvents.dedupeKey, "charge.success:777002"));
    expect(ev).toMatchObject({ status: "FAILED", attempts: 1 });

    gateway.failVerify = null;
    expect((await sendWebhook(hook.body, hook.signature)).json.data.outcome).toBe("PROCESSED");
    expect(await walletBalance(db, c.userId)).toBe(250_000n);
  });
});

describe("reconciliation of payments left pending", () => {
  it("credits paid ones, leaves recent ones, and expires old unpaid ones", async () => {
    const c = await customer();
    const paid = (await start(c.cookie, "100000")).json.data.reference;
    const unpaidOld = (await start(c.cookie, "200000")).json.data.reference;
    gateway.settle(paid, { status: "SUCCESSFUL" });

    // Too recent: not touched yet.
    await reconcilePendingPayments({ db, payments: gateway, now: () => clock });
    expect((await payment(paid)).status).toBe("PENDING");
    expect(gateway.verifyCalls).not.toContain(paid);

    // 49 hours later (earlier tests' pending payments are reconciled too).
    clock = new Date(clock.getTime() + 49 * 3_600_000);
    const summary = await reconcilePendingPayments({ db, payments: gateway, now: () => clock, });
    expect(summary.errors).toBe(0);
    expect(summary.successful).toBeGreaterThanOrEqual(1);
    expect(summary.expired).toBeGreaterThanOrEqual(1);
    expect(await payment(paid)).toMatchObject({ status: "SUCCESSFUL" });
    expect(await walletBalance(db, c.userId)).toBe(100_000n);
    expect(await payment(unpaidOld)).toMatchObject({ status: "ABANDONED", failureReason: "expired_unpaid" });
  });
});

describe("ledger", () => {
  it("is consistent after all funding activity", async () => {
    const report = await verifyLedger(db);
    expect(report.issues).toEqual([]);
    const [row] = await query<{ n: string }>(db, sql`SELECT count(*)::text AS n FROM ledger_transactions WHERE type = 'WALLET_FUNDING'`);
    expect(Number(row!.n)).toBeGreaterThanOrEqual(4);
  });
});
