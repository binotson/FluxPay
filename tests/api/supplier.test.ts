/**
 * Supplier catalogue sync and supplier webhooks on PGlite with production
 * migrations, against a SIMULATED supplier (tests/support/fake-vtu).
 */
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PATCH as patchStatus } from "@/app/api/v1/admin/catalogue/products/[id]/status/route";
import { POST as adminCreate } from "@/app/api/v1/admin/catalogue/products/route";
import { POST as createSession } from "@/app/api/v1/auth/session/route";
import { GET as listProducts } from "@/app/api/v1/catalogue/products/route";
import { POST as vtuWebhook } from "@/app/api/v1/webhooks/vtu/route";
import { overrideDeps, resetDeps } from "@/server/container";
import { networks, providerProducts, serviceProviders, users, webhookEvents } from "@/server/db/schema";
import type { Database } from "@/server/db/types";
import { syncSupplierCatalogue } from "@/server/services/catalogue/supplier-sync";
import { createTestDatabase, type TestDatabase } from "../db/test-database";
import { call, callWithParams, sessionCookieFrom } from "../support/api";
import { FakeIdentityProvider } from "../support/fake-identity";
import { SimulatedVtuProvider, signedVtuWebhook } from "../support/fake-vtu";

let tdb: TestDatabase;
let db: Database;
let vtu: SimulatedVtuProvider;
const t0 = new Date("2026-11-29T10:00:00Z");

async function supplierProducts() {
  return db.select().from(providerProducts).orderBy(providerProducts.providerProductCode);
}

beforeAll(async () => {
  tdb = await createTestDatabase();
  db = tdb.db as unknown as Database;
  vtu = new SimulatedVtuProvider();
});

afterAll(async () => {
  resetDeps();
  await tdb.client.close();
});

describe("catalogue sync", () => {
  it("creates the supplier, networks, billers and supplier products", async () => {
    const s = await syncSupplierCatalogue(db, vtu, t0);
    expect(s).toMatchObject({ environment: "TEST", networksCreated: 2, billersCreated: 2, productsCreated: 6, productsMadeUnavailable: 0 });

    const [provider] = await db.select().from(serviceProviders);
    expect(provider).toMatchObject({ code: "PAYBETA", environment: "TEST", isActive: true, adapter: "paybeta" });
    expect([...provider!.supportedServices].sort()).toEqual(["AIRTIME", "CABLE_TV", "DATA", "ELECTRICITY"]);

    const rows = await supplierProducts();
    expect(rows.map((r) => r.providerProductCode)).toEqual([
      "glo_vtu",
      "gotv:SUPA",
      "ikeja-electric:electricity",
      "mtn_data:1GB",
      "mtn_data:2GB",
      "mtn_vtu",
    ]);
    expect(rows.find((r) => r.providerProductCode === "mtn_data:1GB")).toMatchObject({
      serviceType: "DATA",
      costKobo: 50_000n,
      isAvailable: true,
      raw: { meta: { service: "mtn_data", code: "1GB" } },
      serviceProductId: null,
    });
  });

  it("is idempotent and reports cost changes", async () => {
    vtu.catalogue.products.find((p) => p.code === "mtn_data:1GB")!.costKobo = 52_000n;
    const s = await syncSupplierCatalogue(db, vtu, new Date(t0.getTime() + 60_000));
    expect(s).toMatchObject({ networksCreated: 0, billersCreated: 0, productsCreated: 0, productsUpdated: 6 });
    expect(s.costChanges).toEqual([{ code: "mtn_data:1GB", fromKobo: "50000", toKobo: "52000" }]);
    expect(await supplierProducts()).toHaveLength(6);
  });

  it("keeps staff changes to networks", async () => {
    await db.update(networks).set({ isActive: false, name: "MTN Nigeria" }).where(eq(networks.code, "MTN"));
    await syncSupplierCatalogue(db, vtu, t0);
    const [mtn] = await db.select().from(networks).where(eq(networks.code, "MTN"));
    expect(mtn).toMatchObject({ isActive: false, name: "MTN Nigeria" });
    await db.update(networks).set({ isActive: true }).where(eq(networks.code, "MTN"));
  });

  it("marks products the supplier dropped as unavailable, but only for categories fetched completely", async () => {
    vtu.catalogue.products = vtu.catalogue.products.filter((p) => p.code !== "mtn_data:2GB" && p.code !== "gotv:SUPA");
    // Cable failed to load this time: its products must not be touched.
    vtu.catalogue.completeServices = ["AIRTIME", "DATA", "ELECTRICITY"];
    const s = await syncSupplierCatalogue(db, vtu, t0);
    expect(s.productsMadeUnavailable).toBe(1);
    const rows = await supplierProducts();
    expect(rows.find((r) => r.providerProductCode === "mtn_data:2GB")!.isAvailable).toBe(false);
    expect(rows.find((r) => r.providerProductCode === "gotv:SUPA")!.isAvailable).toBe(true);
    // The supplier keeps CABLE_TV in its supported list despite the partial run.
    const [provider] = await db.select().from(serviceProviders);
    expect(provider!.supportedServices).toContain("CABLE_TV");
  });

  it("writes nothing when the supplier cannot be reached", async () => {
    const before = await supplierProducts();
    vtu.catalogueError = new Error("supplier down");
    await expect(syncSupplierCatalogue(db, vtu, t0)).rejects.toThrow(/supplier down/);
    vtu.catalogueError = null;
    expect(await supplierProducts()).toEqual(before);
  });
});

describe("from supplier catalogue to customer catalogue", () => {
  it("a synced supplier product goes on sale only after staff price and activate it", async () => {
    const idp = new FakeIdentityProvider();
    overrideDeps({ db, identity: idp, vtu });
    idp.addUser({ uid: "sup-admin", email: "sup-admin@test.invalid", emailVerified: true });
    const r = await call(createSession, "POST", "/api/v1/auth/session", { body: { idToken: idp.issueIdToken("sup-admin") } });
    await db.update(users).set({ role: "ADMIN", mfaEnabled: true }).where(eq(users.firebaseUid, "sup-admin"));
    const cookie = sessionCookieFrom(r.res)!;

    expect((await call(listProducts, "GET", "/api/v1/catalogue/products")).json.data).toEqual([]);

    const [pp] = await db.select().from(providerProducts).where(eq(providerProducts.providerProductCode, "mtn_data:1GB"));
    const created = await call(adminCreate, "POST", "/x", {
      cookie,
      body: { providerProductId: pp!.id, name: "1GB Monthly", dataVolumeMb: 1024, validityDays: 30, pricing: { pricingMode: "COST_PLUS_BPS", markupBps: 500 }, reason: "launch Paybeta 1GB" },
    });
    expect(created.status).toBe(201);
    await callWithParams(patchStatus, { id: created.json.data.id }, "PATCH", "/x", { cookie, body: { isActive: true, reason: "go live in sandbox" } });

    const pub = (await call(listProducts, "GET", "/api/v1/catalogue/products")).json.data;
    // ₦520 cost (after the cost change above) + 5% = ₦546.
    expect(pub).toEqual([expect.objectContaining({ slug: "mtn-1gb-monthly", pricing: { type: "FIXED", priceKobo: "54600" } })]);
    expect(JSON.stringify(pub)).not.toMatch(/PAYBETA|mtn_data|meta/);
  });
});

describe("supplier webhooks", () => {
  beforeEach(() => overrideDeps({ db, vtu }));

  async function send(body: string, signature?: string) {
    return call(vtuWebhook, "POST", "/api/v1/webhooks/vtu", {
      origin: null,
      headers: { "content-type": "application/json", ...(signature ? { Signature: signature } : {}) },
      rawBody: body,
    });
  }

  it("records an authenticated event once, without tokens", async () => {
    const hook = signedVtuWebhook("transaction.successful", { reference: "FXPV20261129WEBHOOK1", status: "SUCCESSFUL", token: "9999-8888-7777" });
    expect((await send(hook.body, hook.signature)).json.data.outcome).toBe("RECORDED");
    expect((await send(hook.body, hook.signature)).json.data.outcome).toBe("DUPLICATE");
    const rows = await db.select().from(webhookEvents).where(eq(webhookEvents.source, "paybeta"));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ eventType: "transaction.successful", status: "RECEIVED", signatureValid: true });
    expect(JSON.stringify(rows[0]!.payload)).not.toContain("9999-8888-7777");
  });

  it("records a later status change for the same reference separately", async () => {
    const pending = signedVtuWebhook("transaction.pending", { reference: "FXPV20261129WEBHOOK2", status: "PENDING" });
    const done = signedVtuWebhook("transaction.successful", { reference: "FXPV20261129WEBHOOK2", status: "SUCCESSFUL" });
    expect((await send(pending.body, pending.signature)).json.data.outcome).toBe("RECORDED");
    expect((await send(done.body, done.signature)).json.data.outcome).toBe("RECORDED");
  });

  it("rejects unsigned and forged webhooks and stores nothing", async () => {
    const before = (await db.execute(sql`SELECT count(*)::int AS n FROM webhook_events`)) as unknown as { rows: { n: number }[] };
    const forged = signedVtuWebhook("transaction.successful", { reference: "FXPV20261129FORGED01" }, "attacker-key");
    expect((await send(forged.body, forged.signature)).status).toBe(401);
    expect((await send(forged.body)).status).toBe(401);
    const after = (await db.execute(sql`SELECT count(*)::int AS n FROM webhook_events`)) as unknown as { rows: { n: number }[] };
    expect(after.rows[0]!.n).toBe(before.rows[0]!.n);
  });

  it("answers 503 when no supplier is configured", async () => {
    vtu.configured = false;
    const hook = signedVtuWebhook("transaction.successful", { reference: "FXPV20261129WEBHOOK3" });
    expect((await send(hook.body, hook.signature)).status).toBe(503);
    vtu.configured = true;
  });
});

describe("operator pricing script actor", () => {
  it("records changes by a server script with no user id but its user agent, and still refuses below-cost prices", async () => {
    const { createProductFromSupplier, updateProductStatus } = await import("@/server/services/catalogue/admin-catalogue-service");
    const { adminAuditLogs } = await import("@/server/db/schema");
    const { isNull, isNotNull, and: andOp } = await import("drizzle-orm");
    await syncSupplierCatalogue(db, vtu, new Date());
    const [pp] = await db
      .select()
      .from(providerProducts)
      .where(andOp(eq(providerProducts.isAvailable, true), isNull(providerProducts.serviceProductId), isNotNull(providerProducts.costKobo)))
      .limit(1);
    expect(pp).toBeDefined();
    const actor = { userId: null, role: "SUPER_ADMIN" as const, ipHash: null, userAgent: "cli:catalogue-price" };

    await expect(
      createProductFromSupplier(db, "TEST", actor, { providerProductId: pp!.id, pricing: { pricingMode: "FIXED_PRICE", fixedPriceKobo: 1n }, reason: "too cheap" }, new Date()),
    ).rejects.toMatchObject({ code: "PRICE_BELOW_COST" });

    const product = await createProductFromSupplier(db, "TEST", actor, { providerProductId: pp!.id, pricing: { pricingMode: "COST_PLUS_BPS", markupBps: 500 }, reason: "owner rule 5%" }, new Date());
    await updateProductStatus(db, "TEST", actor, product.id, { isActive: true, reason: "owner rule 5%" });
    const logs = await db.select().from(adminAuditLogs).where(eq(adminAuditLogs.targetId, product.id));
    expect(logs.length).toBe(2);
    for (const log of logs) expect(log).toMatchObject({ actorUserId: null, actorRole: "SUPER_ADMIN", userAgent: "cli:catalogue-price", reason: "owner rule 5%" });

    const { renameProduct } = await import("@/server/services/catalogue/admin-catalogue-service");
    const renamed = await renameProduct(db, "TEST", actor, product.id, { name: "  Clean name  ", reason: "remove supplier price" });
    expect(renamed.name).toBe("Clean name");
    await renameProduct(db, "TEST", actor, product.id, { name: "Clean name", reason: "no change" });
    const after = await db.select().from(adminAuditLogs).where(eq(adminAuditLogs.targetId, product.id));
    expect(after.filter((l) => l.action === "catalogue.product.renamed")).toHaveLength(1);
    await expect(renameProduct(db, "TEST", actor, product.id, { name: "x", reason: "too short" })).rejects.toMatchObject({ code: "VALIDATION_FAILED" });
  });
});
