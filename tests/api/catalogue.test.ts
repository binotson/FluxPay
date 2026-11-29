/**
 * Catalogue API against real Postgres (PGlite) with production migrations.
 * Suppliers, networks, billers and products below are TEST FIXTURES with
 * deliberately fictional codes; real ones come from the supplier sync.
 */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GET as getProduct } from "@/app/api/v1/catalogue/products/[slug]/route";
import { GET as listProducts } from "@/app/api/v1/catalogue/products/route";
import { GET as listCategories } from "@/app/api/v1/catalogue/categories/route";
import { GET as listNetworks } from "@/app/api/v1/catalogue/networks/route";
import { GET as listBillers } from "@/app/api/v1/catalogue/billers/route";
import { PATCH as patchPricing } from "@/app/api/v1/admin/catalogue/products/[id]/pricing/route";
import { PATCH as patchStatus } from "@/app/api/v1/admin/catalogue/products/[id]/status/route";
import { GET as adminList, POST as adminCreate } from "@/app/api/v1/admin/catalogue/products/route";
import { GET as adminProviderProducts } from "@/app/api/v1/admin/catalogue/provider-products/route";
import { POST as createSession } from "@/app/api/v1/auth/session/route";
import type { UserRole } from "@/server/auth/rbac";
import { overrideDeps, resetDeps } from "@/server/container";
import { adminAuditLogs, users } from "@/server/db/schema";
import type { Database } from "@/server/db/types";
import { createTestDatabase, type TestDatabase } from "../db/test-database";
import { call, callWithParams, sessionCookieFrom } from "../support/api";
import { FakeIdentityProvider } from "../support/fake-identity";

let tdb: TestDatabase;
let db: Database;
let idp: FakeIdentityProvider;
let n = 0;

const ids: Record<string, string> = {};

async function q<T = Record<string, unknown>>(text: string, params: unknown[] = []) {
  return (await tdb.client.query<T>(text, params)).rows;
}

async function insertId(text: string, params: unknown[]): Promise<string> {
  const rows = await q<{ id: string }>(`${text} RETURNING id`, params);
  return rows[0]!.id;
}

async function provider(code: string, env: "TEST" | "LIVE", priority: number, active = true) {
  ids[code] = await insertId(
    `INSERT INTO service_providers (code, name, adapter, environment, is_active, priority)
     VALUES ($1, $1, 'fixture', $2, $3, $4)`,
    [code, env, active, priority],
  );
}

async function supplierProduct(
  key: string,
  opts: {
    provider: string;
    serviceType: string;
    network?: string;
    biller?: string;
    cost?: bigint | null;
    discountBps?: number | null;
    available?: boolean;
    product?: string;
  },
) {
  ids[key] = await insertId(
    `INSERT INTO provider_products (provider_id, provider_product_code, service_product_id, service_type,
       network_id, biller_id, name, cost_kobo, cost_discount_bps, is_available, last_synced_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, now())`,
    [
      ids[opts.provider],
      key,
      opts.product ? ids[opts.product] : null,
      opts.serviceType,
      opts.network ? ids[opts.network] : null,
      opts.biller ? ids[opts.biller] : null,
      `Fixture ${key}`,
      opts.cost === undefined || opts.cost === null ? null : opts.cost.toString(),
      opts.discountBps ?? null,
      opts.available ?? true,
    ],
  );
}

async function retailProduct(
  slug: string,
  opts: {
    serviceType: string;
    network?: string;
    biller?: string;
    mode: "COST_PLUS_BPS" | "FIXED_PRICE" | "FACE_VALUE";
    markupBps?: number;
    fixedPriceKobo?: bigint;
    min?: bigint;
    max?: bigint;
    active?: boolean;
    featured?: boolean;
  },
) {
  ids[slug] = await insertId(
    `INSERT INTO service_products (service_type, network_id, biller_id, slug, name, pricing_mode, markup_bps,
       fixed_price_kobo, min_amount_kobo, max_amount_kobo, is_active, is_featured, data_volume_mb)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
    [
      opts.serviceType,
      opts.network ? ids[opts.network] : null,
      opts.biller ? ids[opts.biller] : null,
      slug,
      `Fixture ${slug}`,
      opts.mode,
      opts.markupBps ?? null,
      opts.fixedPriceKobo?.toString() ?? null,
      opts.min?.toString() ?? null,
      opts.max?.toString() ?? null,
      opts.active ?? true,
      opts.featured ?? false,
      opts.serviceType === "DATA" ? 1024 : null,
    ],
  );
}

async function staffSession(role: UserRole, opts: { mfa?: boolean } = {}) {
  n += 1;
  const uid = `cat-${n}`;
  idp.addUser({ uid, email: `cat${n}@test.invalid`, emailVerified: true });
  const r = await call(createSession, "POST", "/api/v1/auth/session", {
    body: { idToken: idp.issueIdToken(uid) },
    ip: `192.0.2.${n}`,
  });
  // Promotion happens out-of-band (admin tooling); simulated directly in the DB.
  await db.update(users).set({ role, mfaEnabled: opts.mfa ?? false }).where(eq(users.firebaseUid, uid));
  return sessionCookieFrom(r.res)!;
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
  overrideDeps({ db, identity: idp });
});

describe("empty catalogue", () => {
  it("lists the four service categories with no products, and nothing else", async () => {
    const cats = await call(listCategories, "GET", "/api/v1/catalogue/categories");
    expect(cats.status).toBe(200);
    expect(cats.json.data.map((c: { code: string }) => c.code)).toEqual(["DATA", "AIRTIME", "CABLE_TV", "ELECTRICITY"]);
    expect(cats.json.data.every((c: { productCount: number }) => c.productCount === 0)).toBe(true);

    expect((await call(listProducts, "GET", "/api/v1/catalogue/products")).json.data).toEqual([]);
    expect((await call(listNetworks, "GET", "/api/v1/catalogue/networks")).json.data).toEqual([]);
    expect((await call(listBillers, "GET", "/api/v1/catalogue/billers")).json.data).toEqual([]);
  });
});

describe("public catalogue", () => {
  beforeAll(async () => {
    await provider("SUP_PREFERRED", "TEST", 10);
    await provider("SUP_BACKUP", "TEST", 20);
    await provider("SUP_LIVE", "LIVE", 1);
    await provider("SUP_OFF", "TEST", 0, false);

    ids.NET_A = await insertId(`INSERT INTO networks (code, name) VALUES ('NET_A', 'Network A')`, []);
    ids.NET_OFF = await insertId(`INSERT INTO networks (code, name, is_active) VALUES ('NET_OFF', 'Network Off', false)`, []);
    ids.DISCO_X = await insertId(
      `INSERT INTO billers (kind, code, name, supports_prepaid) VALUES ('ELECTRICITY', 'DISCO_X', 'Disco X', true)`,
      [],
    );

    // Sellable: cost-plus, preferred supplier wins even though the backup is cheaper.
    await retailProduct("net-a-1gb", { serviceType: "DATA", network: "NET_A", mode: "COST_PLUS_BPS", markupBps: 500 });
    await supplierProduct("PP_1GB_PREF", { provider: "SUP_PREFERRED", serviceType: "DATA", network: "NET_A", cost: 100_000n, product: "net-a-1gb" });
    await supplierProduct("PP_1GB_BACKUP", { provider: "SUP_BACKUP", serviceType: "DATA", network: "NET_A", cost: 90_000n, product: "net-a-1gb" });
    // An inactive supplier with priority 0 must be ignored.
    await supplierProduct("PP_1GB_OFF", { provider: "SUP_OFF", serviceType: "DATA", network: "NET_A", cost: 1_000n, product: "net-a-1gb" });

    // Sellable, featured, fixed price.
    await retailProduct("net-a-2gb", { serviceType: "DATA", network: "NET_A", mode: "FIXED_PRICE", fixedPriceKobo: 200_000n, featured: true });
    await supplierProduct("PP_2GB", { provider: "SUP_PREFERRED", serviceType: "DATA", network: "NET_A", cost: 190_000n, product: "net-a-2gb" });

    // Sellable face-value airtime.
    await retailProduct("net-a-airtime", { serviceType: "AIRTIME", network: "NET_A", mode: "FACE_VALUE", min: 5_000n, max: 5_000_000n });
    await supplierProduct("PP_AIRTIME", { provider: "SUP_PREFERRED", serviceType: "AIRTIME", network: "NET_A", discountBps: 300, product: "net-a-airtime" });

    // Sellable electricity.
    await retailProduct("disco-x-prepaid", { serviceType: "ELECTRICITY", biller: "DISCO_X", mode: "FACE_VALUE", min: 100_000n, max: 10_000_000n });
    await supplierProduct("PP_DISCO", { provider: "SUP_PREFERRED", serviceType: "ELECTRICITY", biller: "DISCO_X", discountBps: 50, product: "disco-x-prepaid" });

    // NOT sellable, for different reasons:
    await retailProduct("hidden-inactive", { serviceType: "DATA", network: "NET_A", mode: "COST_PLUS_BPS", markupBps: 0, active: false });
    await supplierProduct("PP_INACTIVE", { provider: "SUP_PREFERRED", serviceType: "DATA", network: "NET_A", cost: 1_000n, product: "hidden-inactive" });

    await retailProduct("hidden-network-off", { serviceType: "DATA", network: "NET_OFF", mode: "COST_PLUS_BPS", markupBps: 0 });
    await supplierProduct("PP_NET_OFF", { provider: "SUP_PREFERRED", serviceType: "DATA", network: "NET_OFF", cost: 1_000n, product: "hidden-network-off" });

    await retailProduct("hidden-live-only", { serviceType: "DATA", network: "NET_A", mode: "COST_PLUS_BPS", markupBps: 0 });
    await supplierProduct("PP_LIVE", { provider: "SUP_LIVE", serviceType: "DATA", network: "NET_A", cost: 1_000n, product: "hidden-live-only" });

    await retailProduct("hidden-unavailable", { serviceType: "DATA", network: "NET_A", mode: "COST_PLUS_BPS", markupBps: 0 });
    await supplierProduct("PP_UNAVAILABLE", { provider: "SUP_PREFERRED", serviceType: "DATA", network: "NET_A", cost: 1_000n, available: false, product: "hidden-unavailable" });

    await retailProduct("hidden-below-cost", { serviceType: "DATA", network: "NET_A", mode: "FIXED_PRICE", fixedPriceKobo: 50_000n });
    await supplierProduct("PP_BELOW", { provider: "SUP_PREFERRED", serviceType: "DATA", network: "NET_A", cost: 60_000n, product: "hidden-below-cost" });

    await retailProduct("hidden-no-offer", { serviceType: "DATA", network: "NET_A", mode: "COST_PLUS_BPS", markupBps: 0 });
  });

  it("lists only sellable products: featured first, then by service, then by price", async () => {
    const { status, json } = await call(listProducts, "GET", "/api/v1/catalogue/products");
    expect(status).toBe(200);
    expect(json.data.map((p: { slug: string }) => p.slug)).toEqual([
      "net-a-2gb",
      "net-a-1gb",
      "net-a-airtime",
      "disco-x-prepaid",
    ]);
  });

  it("prices from the preferred active supplier, rounded up to the naira", async () => {
    const { json } = await callWithParams(getProduct, { slug: "net-a-1gb" }, "GET", "/api/v1/catalogue/products/net-a-1gb");
    // ₦1,000 from the preferred supplier + 5% = ₦1,050 (not the cheaper backup, nor the inactive supplier).
    expect(json.data.pricing).toEqual({ type: "FIXED", priceKobo: "105000" });
    expect(json.data.network).toEqual({ code: "NET_A", name: "Network A" });
    expect(json.data.dataVolumeMb).toBe(1024);
  });

  it("describes face-value products as a whole-naira range", async () => {
    const { json } = await callWithParams(getProduct, { slug: "net-a-airtime" }, "GET", "/x");
    expect(json.data.pricing).toEqual({ type: "RANGE", minKobo: "5000", maxKobo: "5000000", stepKobo: "100" });
  });

  it("never exposes supplier costs, margins or identities", async () => {
    const { json } = await call(listProducts, "GET", "/api/v1/catalogue/products");
    const body = JSON.stringify(json);
    for (const leak of ["cost", "margin", "discount", "SUP_", "PP_", "provider", "markup"]) {
      expect(body).not.toContain(leak);
    }
  });

  it("filters by service type, network and biller", async () => {
    const data = (await call(listProducts, "GET", "/api/v1/catalogue/products?serviceType=DATA&network=net_a")).json.data;
    expect(data.map((p: { slug: string }) => p.slug)).toEqual(["net-a-2gb", "net-a-1gb"]);

    const elec = (await call(listProducts, "GET", "/api/v1/catalogue/products?biller=DISCO_X")).json.data;
    expect(elec.map((p: { slug: string }) => p.slug)).toEqual(["disco-x-prepaid"]);
  });

  it("lists only networks and billers with something on sale", async () => {
    expect((await call(listNetworks, "GET", "/api/v1/catalogue/networks")).json.data).toEqual([
      { code: "NET_A", name: "Network A", productCount: 3 },
    ]);
    expect((await call(listNetworks, "GET", "/api/v1/catalogue/networks?serviceType=AIRTIME")).json.data).toEqual([
      { code: "NET_A", name: "Network A", productCount: 1 },
    ]);
    expect((await call(listBillers, "GET", "/api/v1/catalogue/billers?kind=CABLE_TV")).json.data).toEqual([]);
    expect((await call(listBillers, "GET", "/api/v1/catalogue/billers?kind=ELECTRICITY")).json.data).toEqual([
      { code: "DISCO_X", name: "Disco X", kind: "ELECTRICITY", supportsPrepaid: true, supportsPostpaid: false, productCount: 1 },
    ]);
  });

  it("counts sellable products per category", async () => {
    const cats = (await call(listCategories, "GET", "/api/v1/catalogue/categories")).json.data;
    expect(Object.fromEntries(cats.map((c: { code: string; productCount: number }) => [c.code, c.productCount]))).toEqual({
      DATA: 2,
      AIRTIME: 1,
      CABLE_TV: 0,
      ELECTRICITY: 1,
    });
  });

  it("returns the same 404 for unknown and unavailable products", async () => {
    for (const slug of ["does-not-exist", "hidden-inactive", "hidden-below-cost", "hidden-live-only", "Not A Slug!"]) {
      const { status, json } = await callWithParams(getProduct, { slug }, "GET", "/x");
      expect(status).toBe(404);
      expect(json.error?.message).toBe("This product is not available.");
    }
  });

  it("rejects unknown, invalid and repeated query parameters", async () => {
    expect((await call(listProducts, "GET", "/api/v1/catalogue/products?price=1")).status).toBe(400);
    expect((await call(listProducts, "GET", "/api/v1/catalogue/products?serviceType=LOANS")).status).toBe(400);
    expect((await call(listProducts, "GET", "/api/v1/catalogue/products?network=A&network=B")).status).toBe(400);
    expect((await call(listNetworks, "GET", "/api/v1/catalogue/networks?serviceType=CABLE_TV")).status).toBe(400);
  });

  it("needs no sign-in to browse", async () => {
    expect((await call(listProducts, "GET", "/api/v1/catalogue/products", { origin: null })).status).toBe(200);
  });
});

describe("admin catalogue", () => {
  let admin: string;

  beforeAll(async () => {
    await supplierProduct("PP_NEW_5GB", { provider: "SUP_PREFERRED", serviceType: "DATA", network: "NET_A", cost: 400_000n });
    await supplierProduct("PP_NEW_NOCOST", { provider: "SUP_PREFERRED", serviceType: "DATA", network: "NET_A", cost: null });
  });

  beforeEach(async () => {
    admin = await staffSession("ADMIN", { mfa: true });
  });

  describe("access control", () => {
    it("requires sign-in", async () => {
      expect((await call(adminList, "GET", "/api/v1/admin/catalogue/products")).status).toBe(401);
    });

    it("refuses customers, resellers and support staff", async () => {
      for (const role of ["CUSTOMER", "RESELLER", "SUPPORT"] as const) {
        const { status, json } = await call(adminList, "GET", "/x", { cookie: await staffSession(role, { mfa: true }) });
        expect(status).toBe(403);
        expect(JSON.stringify(json)).not.toContain("costKobo");
      }
    });

    it("refuses admins without two-factor authentication", async () => {
      const noMfa = await staffSession("ADMIN", { mfa: false });
      expect((await call(adminList, "GET", "/x", { cookie: noMfa })).status).toBe(403);
      const pricing = await callWithParams(patchPricing, { id: ids["net-a-1gb"]! }, "PATCH", "/x", {
        cookie: noMfa,
        body: { pricing: { pricingMode: "COST_PLUS_BPS", markupBps: 1 }, reason: "attempt without mfa" },
      });
      expect(pricing.status).toBe(403);
    });

    it("refuses cross-site requests made with a staff cookie", async () => {
      const { status } = await callWithParams(patchStatus, { id: ids["net-a-1gb"]! }, "PATCH", "/x", {
        cookie: admin,
        origin: "https://evil.example",
        body: { isActive: false, reason: "csrf attempt" },
      });
      expect(status).toBe(403);
    });
  });

  it("shows staff costs, margins and why a product is not on sale", async () => {
    const { status, json } = await call(adminList, "GET", "/api/v1/admin/catalogue/products?status=all", { cookie: admin });
    expect(status).toBe(200);
    const bySlug = Object.fromEntries(json.data.map((p: { slug: string }) => [p.slug, p]));
    expect(bySlug["net-a-1gb"]).toMatchObject({
      sellable: true,
      price: { ok: true, type: "FIXED", priceKobo: "105000", costKobo: "100000", marginKobo: "5000" },
      bestOffer: { providerCode: "SUP_PREFERRED", costKobo: "100000" },
      offerCount: 2,
    });
    expect(bySlug["hidden-below-cost"]).toMatchObject({ sellable: false, price: { ok: false, reason: "BELOW_COST" } });
    expect(bySlug["hidden-no-offer"]).toMatchObject({ sellable: false, price: { ok: false, reason: "NO_COST" }, bestOffer: null });
  });

  it("lists supplier products that are not yet on sale", async () => {
    const { json } = await call(adminProviderProducts, "GET", "/x?unmapped=true", { cookie: admin });
    const codes = json.data.map((p: { providerProductCode: string }) => p.providerProductCode);
    expect(codes).toContain("PP_NEW_5GB");
    expect(codes).not.toContain("PP_1GB_PREF");
  });

  describe("creating and activating a product", () => {
    let productId: string;

    it("refuses a price below the supplier's cost", async () => {
      const { status, json } = await call(adminCreate, "POST", "/x", {
        cookie: admin,
        body: {
          providerProductId: ids.PP_NEW_5GB,
          pricing: { pricingMode: "FIXED_PRICE", fixedPriceKobo: "399999" },
          reason: "launch 5GB bundle",
        },
      });
      expect(status).toBe(422);
      expect(json.error?.code).toBe("PRICE_BELOW_COST");
    });

    it("creates an inactive product linked to the supplier product, and audits it", async () => {
      const { status, json } = await call(adminCreate, "POST", "/x", {
        cookie: admin,
        ip: "198.51.100.77",
        body: {
          providerProductId: ids.PP_NEW_5GB,
          name: "5GB Monthly",
          dataVolumeMb: 5120,
          validityDays: 30,
          pricing: { pricingMode: "FIXED_PRICE", fixedPriceKobo: "450000" },
          reason: "launch 5GB bundle",
        },
      });
      expect(status).toBe(201);
      expect(json.data).toMatchObject({
        slug: "net-a-5gb-monthly",
        isActive: false,
        sellable: false,
        price: { ok: true, priceKobo: "450000", marginKobo: "50000" },
      });
      productId = json.data.id;

      const [link] = await q<{ service_product_id: string }>(
        `SELECT service_product_id FROM provider_products WHERE id = $1`,
        [ids.PP_NEW_5GB],
      );
      expect(link!.service_product_id).toBe(productId);

      const logs = await db.select().from(adminAuditLogs).where(eq(adminAuditLogs.targetId, productId));
      expect(logs).toHaveLength(1);
      expect(logs[0]).toMatchObject({ action: "catalogue.product.created", actorRole: "ADMIN", reason: "launch 5GB bundle" });
      expect(logs[0]!.ipHash).toMatch(/^[0-9a-f]{64}$/);
      expect(JSON.stringify(logs[0])).not.toContain("198.51.100.77");

      // Not visible to customers until activated.
      expect((await callWithParams(getProduct, { slug: "net-a-5gb-monthly" }, "GET", "/x")).status).toBe(404);
    });

    it("refuses to map the same supplier product twice or reuse a slug", async () => {
      const again = await call(adminCreate, "POST", "/x", {
        cookie: admin,
        body: { providerProductId: ids.PP_NEW_5GB, pricing: { pricingMode: "COST_PLUS_BPS", markupBps: 100 }, reason: "duplicate" },
      });
      expect(again.status).toBe(409);

      const slugClash = await call(adminCreate, "POST", "/x", {
        cookie: admin,
        body: {
          providerProductId: ids.PP_NEW_NOCOST,
          slug: "net-a-1gb",
          pricing: { pricingMode: "COST_PLUS_BPS", markupBps: 100 },
          reason: "slug clash",
        },
      });
      expect(slugClash.status).toBe(409);
    });

    it("activates it, after which customers can buy it", async () => {
      const { status, json } = await callWithParams(patchStatus, { id: productId }, "PATCH", "/x", {
        cookie: admin,
        body: { isActive: true, reason: "reviewed and approved" },
      });
      expect(status).toBe(200);
      expect(json.data).toMatchObject({ isActive: true, sellable: true });

      const pub = await callWithParams(getProduct, { slug: "net-a-5gb-monthly" }, "GET", "/x");
      expect(pub.json.data.pricing).toEqual({ type: "FIXED", priceKobo: "450000" });
    });

    it("refuses to activate a product that cannot be priced", async () => {
      const created = await call(adminCreate, "POST", "/x", {
        cookie: admin,
        body: {
          providerProductId: ids.PP_NEW_NOCOST,
          pricing: { pricingMode: "COST_PLUS_BPS", markupBps: 100 },
          reason: "staging a product without cost",
        },
      });
      expect(created.status).toBe(201);
      const { status, json } = await callWithParams(patchStatus, { id: created.json.data.id }, "PATCH", "/x", {
        cookie: admin,
        body: { isActive: true, reason: "try to activate" },
      });
      expect(status).toBe(422);
      expect(json.error).toMatchObject({ code: "PRODUCT_UNAVAILABLE", details: { reason: "NO_COST" } });
    });
  });

  describe("changing prices", () => {
    it("updates the public price and records before/after with the reason", async () => {
      const id = ids["net-a-1gb"]!;
      const { status, json } = await callWithParams(patchPricing, { id }, "PATCH", "/x", {
        cookie: admin,
        body: { pricing: { pricingMode: "COST_PLUS_BPS", markupBps: 1000 }, reason: "supplier margin review" },
      });
      expect(status).toBe(200);
      expect(json.data.price).toMatchObject({ priceKobo: "110000", marginKobo: "10000" });

      const pub = await callWithParams(getProduct, { slug: "net-a-1gb" }, "GET", "/x");
      expect(pub.json.data.pricing.priceKobo).toBe("110000");

      const [log] = await db.select().from(adminAuditLogs).where(eq(adminAuditLogs.targetId, id));
      expect(log).toMatchObject({
        action: "catalogue.product.pricing_updated",
        reason: "supplier margin review",
        before: expect.objectContaining({ markupBps: 500 }),
        after: expect.objectContaining({ markupBps: 1000 }),
      });
    });

    it("refuses a fixed price below cost and leaves the product unchanged", async () => {
      const id = ids["net-a-2gb"]!;
      const { status, json } = await callWithParams(patchPricing, { id }, "PATCH", "/x", {
        cookie: admin,
        body: { pricing: { pricingMode: "FIXED_PRICE", fixedPriceKobo: "189999" }, reason: "price cut" },
      });
      expect(status).toBe(422);
      expect(json.error).toMatchObject({ code: "PRICE_BELOW_COST", details: { costKobo: "190000" } });
      const pub = await callWithParams(getProduct, { slug: "net-a-2gb" }, "GET", "/x");
      expect(pub.json.data.pricing.priceKobo).toBe("200000");
      expect(await db.select().from(adminAuditLogs).where(eq(adminAuditLogs.targetId, id))).toHaveLength(0);
    });

    it("refuses a change that would make an active product unsellable", async () => {
      // The 1GB offers have a fixed cost but no face-value discount.
      const { status, json } = await callWithParams(patchPricing, { id: ids["net-a-1gb"]! }, "PATCH", "/x", {
        cookie: admin,
        body: { pricing: { pricingMode: "FACE_VALUE", minAmountKobo: "10000", maxAmountKobo: "20000" }, reason: "wrong mode" },
      });
      expect(status).toBe(422);
      expect(json.error?.code).toBe("PRODUCT_UNAVAILABLE");
    });

    it("validates input strictly", async () => {
      const id = ids["net-a-2gb"]!;
      const bad = [
        // Money must be a string of kobo, never a JSON number (float).
        { pricing: { pricingMode: "FIXED_PRICE", fixedPriceKobo: 250000 }, reason: "number amount" },
        { pricing: { pricingMode: "FIXED_PRICE", fixedPriceKobo: "2500.50" }, reason: "decimal amount" },
        { pricing: { pricingMode: "FIXED_PRICE", fixedPriceKobo: "-1" }, reason: "negative amount" },
        { pricing: { pricingMode: "COST_PLUS_BPS", markupBps: 10_001 }, reason: "markup too high" },
        { pricing: { pricingMode: "FACE_VALUE", minAmountKobo: "5050", maxAmountKobo: "10000" }, reason: "not whole naira" },
        { pricing: { pricingMode: "FIXED_PRICE", fixedPriceKobo: "250000" } },
        { pricing: { pricingMode: "FIXED_PRICE", fixedPriceKobo: "250000" }, reason: "x" },
        { pricing: { pricingMode: "FIXED_PRICE", fixedPriceKobo: "250000", markupBps: 5 }, reason: "extra field" },
        { pricing: { pricingMode: "FIXED_PRICE", fixedPriceKobo: "250000" }, reason: "extra top-level", isActive: true },
      ];
      for (const body of bad) {
        const { status } = await callWithParams(patchPricing, { id }, "PATCH", "/x", { cookie: admin, body });
        expect(status, JSON.stringify(body)).toBe(400);
      }
    });

    it("returns 404 for unknown or malformed product ids", async () => {
      const body = { pricing: { pricingMode: "COST_PLUS_BPS", markupBps: 100 }, reason: "unknown product" };
      expect((await callWithParams(patchPricing, { id: "not-a-uuid" }, "PATCH", "/x", { cookie: admin, body })).status).toBe(404);
      expect(
        (await callWithParams(patchPricing, { id: "00000000-0000-4000-8000-000000000000" }, "PATCH", "/x", { cookie: admin, body }))
          .status,
      ).toBe(404);
    });
  });

  it("deactivating removes a product from sale immediately", async () => {
    const { status } = await callWithParams(patchStatus, { id: ids["disco-x-prepaid"]! }, "PATCH", "/x", {
      cookie: admin,
      body: { isActive: false, reason: "supplier outage" },
    });
    expect(status).toBe(200);
    expect((await callWithParams(getProduct, { slug: "disco-x-prepaid" }, "GET", "/x")).status).toBe(404);
    expect((await call(listBillers, "GET", "/api/v1/catalogue/billers")).json.data).toEqual([]);
  });
});
