import "server-only";
import { and, eq, inArray, type SQL } from "drizzle-orm";
import type {
  CatalogueBiller,
  CatalogueCategory,
  CatalogueNetwork,
  CatalogueProduct,
  ServiceType,
} from "@/lib/catalogue/types";
import {
  billers,
  networks,
  providerProducts,
  serviceCategories,
  serviceProducts,
  serviceProviders,
} from "@/server/db/schema";
import type { DbExecutor } from "@/server/db/types";
import { ApiError } from "@/server/http/response";
import { priceProduct, type PricingResult } from "./pricing";

/**
 * Catalogue reads.
 *
 * A product is SELLABLE only when all of these hold:
 *  - the product, its category and its network/biller are active;
 *  - at least one supplier offer exists that is available, from an active
 *    supplier, in the right environment (TEST outside production, LIVE in
 *    production) and in the product's currency;
 *  - pricing succeeds against the best offer (never below cost).
 *
 * The best offer is the one from the preferred supplier (lowest priority
 * number), then the cheapest. Customers never see costs or supplier names.
 */

export type SupplierEnvironment = "TEST" | "LIVE";

export function supplierEnvironmentFor(appEnv: string): SupplierEnvironment {
  return appEnv === "production" ? "LIVE" : "TEST";
}

export interface SupplierOffer {
  providerProductId: string;
  providerId: string;
  /** Adapter-private purchase data from the catalogue sync (raw.meta). */
  meta: Record<string, string>;
  providerCode: string;
  providerName: string;
  providerPriority: number;
  providerProductCode: string;
  name: string;
  costKobo: bigint | null;
  costDiscountBps: number | null;
  lastSyncedAt: Date;
}

export interface CatalogueEntry {
  product: typeof serviceProducts.$inferSelect;
  network: Pick<typeof networks.$inferSelect, "id" | "code" | "name" | "isActive"> | null;
  biller: Pick<
    typeof billers.$inferSelect,
    "id" | "code" | "name" | "kind" | "isActive" | "supportsPrepaid" | "supportsPostpaid"
  > | null;
  categoryActive: boolean;
  /** Usable offers, best first. */
  offers: SupplierOffer[];
  pricing: PricingResult;
  sellable: boolean;
}

function metaFromRaw(raw: unknown): Record<string, string> {
  const meta = raw && typeof raw === "object" ? (raw as { meta?: unknown }).meta : undefined;
  if (!meta || typeof meta !== "object") return {};
  return Object.fromEntries(Object.entries(meta as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === "string"));
}

function compareOffers(a: SupplierOffer, b: SupplierOffer): number {
  if (a.providerPriority !== b.providerPriority) return a.providerPriority - b.providerPriority;
  // Cheapest fixed cost first; for face-value products, the largest discount.
  if (a.costKobo !== null && b.costKobo !== null && a.costKobo !== b.costKobo) return a.costKobo < b.costKobo ? -1 : 1;
  if ((a.costKobo === null) !== (b.costKobo === null)) return a.costKobo === null ? 1 : -1;
  const da = a.costDiscountBps ?? -1;
  const db = b.costDiscountBps ?? -1;
  if (da !== db) return db - da;
  return a.providerProductCode.localeCompare(b.providerProductCode);
}

/** Load products with their best supplier offer and computed price. */
export async function loadCatalogue(
  db: DbExecutor,
  opts: { environment: SupplierEnvironment; productIds?: string[]; serviceType?: ServiceType; slug?: string },
): Promise<CatalogueEntry[]> {
  const where: SQL[] = [];
  if (opts.productIds) {
    if (opts.productIds.length === 0) return [];
    where.push(inArray(serviceProducts.id, opts.productIds));
  }
  if (opts.serviceType) where.push(eq(serviceProducts.serviceType, opts.serviceType));
  if (opts.slug) where.push(eq(serviceProducts.slug, opts.slug));

  const rows = await db
    .select({
      product: serviceProducts,
      network: { id: networks.id, code: networks.code, name: networks.name, isActive: networks.isActive },
      biller: {
        id: billers.id,
        code: billers.code,
        name: billers.name,
        kind: billers.kind,
        isActive: billers.isActive,
        supportsPrepaid: billers.supportsPrepaid,
        supportsPostpaid: billers.supportsPostpaid,
      },
      categoryActive: serviceCategories.isActive,
    })
    .from(serviceProducts)
    .leftJoin(networks, eq(networks.id, serviceProducts.networkId))
    .leftJoin(billers, eq(billers.id, serviceProducts.billerId))
    .leftJoin(serviceCategories, eq(serviceCategories.code, serviceProducts.serviceType))
    .where(where.length ? and(...where) : undefined);

  if (rows.length === 0) return [];

  const offerRows = await db
    .select({
      serviceProductId: providerProducts.serviceProductId,
      currency: providerProducts.currency,
      providerProductId: providerProducts.id,
      providerId: serviceProviders.id,
      raw: providerProducts.raw,
      providerCode: serviceProviders.code,
      providerName: serviceProviders.name,
      providerPriority: serviceProviders.priority,
      providerProductCode: providerProducts.providerProductCode,
      name: providerProducts.name,
      costKobo: providerProducts.costKobo,
      costDiscountBps: providerProducts.costDiscountBps,
      lastSyncedAt: providerProducts.lastSyncedAt,
    })
    .from(providerProducts)
    .innerJoin(serviceProviders, eq(serviceProviders.id, providerProducts.providerId))
    .where(
      and(
        inArray(
          providerProducts.serviceProductId,
          rows.map((r) => r.product.id),
        ),
        eq(providerProducts.isAvailable, true),
        eq(serviceProviders.isActive, true),
        eq(serviceProviders.environment, opts.environment),
      ),
    );

  const offersByProduct = new Map<string, (typeof offerRows)[number][]>();
  for (const o of offerRows) {
    if (!o.serviceProductId) continue;
    const list = offersByProduct.get(o.serviceProductId) ?? [];
    list.push(o);
    offersByProduct.set(o.serviceProductId, list);
  }

  return rows.map(({ product, network, biller, categoryActive }) => {
    const offers = (offersByProduct.get(product.id) ?? [])
      .filter((o) => o.currency === product.currency)
      .map(
        (o): SupplierOffer => ({
          providerProductId: o.providerProductId,
          providerId: o.providerId,
          meta: metaFromRaw(o.raw),
          providerCode: o.providerCode,
          providerName: o.providerName,
          providerPriority: o.providerPriority,
          providerProductCode: o.providerProductCode,
          name: o.name,
          costKobo: o.costKobo,
          costDiscountBps: o.costDiscountBps,
          lastSyncedAt: o.lastSyncedAt,
        }),
      )
      .sort(compareOffers);
    const best = offers[0];
    const pricing = priceProduct(
      {
        pricingMode: product.pricingMode,
        markupBps: product.markupBps,
        fixedPriceKobo: product.fixedPriceKobo,
        minAmountKobo: product.minAmountKobo,
        maxAmountKobo: product.maxAmountKobo,
      },
      best ? { costKobo: best.costKobo, costDiscountBps: best.costDiscountBps } : null,
    );
    const targetActive = (network?.isActive ?? false) || (biller?.isActive ?? false);
    const sellable = product.isActive && categoryActive === true && targetActive && pricing.ok;
    return { product, network, biller, categoryActive: categoryActive === true, offers, pricing, sellable };
  });
}

/** Public shape: no costs, margins or supplier details. */
export function toCatalogueProduct(entry: CatalogueEntry): CatalogueProduct {
  if (!entry.pricing.ok) throw new Error("toCatalogueProduct called on an unpriced product");
  const { product, network, biller } = entry;
  const price = entry.pricing.price;
  return {
    slug: product.slug,
    serviceType: product.serviceType,
    name: product.name,
    description: product.description,
    network: network ? { code: network.code, name: network.name } : null,
    biller: biller ? { code: biller.code, name: biller.name, kind: biller.kind } : null,
    dataVolumeMb: product.dataVolumeMb,
    validityDays: product.validityDays,
    validityLabel: product.validityLabel,
    featured: product.isFeatured,
    pricing:
      price.type === "FIXED"
        ? { type: "FIXED", priceKobo: price.priceKobo.toString() }
        : {
            type: "RANGE",
            minKobo: price.minKobo.toString(),
            maxKobo: price.maxKobo.toString(),
            stepKobo: price.stepKobo.toString(),
          },
  };
}

function sortKey(entry: CatalogueEntry): bigint {
  if (!entry.pricing.ok) return 0n;
  const p = entry.pricing.price;
  return p.type === "FIXED" ? p.priceKobo : p.minKobo;
}

const SERVICE_ORDER: Record<ServiceType, number> = { DATA: 0, AIRTIME: 1, CABLE_TV: 2, ELECTRICITY: 3 };

/** Featured first, then grouped by service, then admin order, then cheapest. */
function compareForDisplay(a: CatalogueEntry, b: CatalogueEntry): number {
  if (a.product.isFeatured !== b.product.isFeatured) return a.product.isFeatured ? -1 : 1;
  const sa = SERVICE_ORDER[a.product.serviceType];
  const sb = SERVICE_ORDER[b.product.serviceType];
  if (sa !== sb) return sa - sb;
  if (a.product.sortOrder !== b.product.sortOrder) return a.product.sortOrder - b.product.sortOrder;
  const pa = sortKey(a);
  const pb = sortKey(b);
  if (pa !== pb) return pa < pb ? -1 : 1;
  return a.product.name.localeCompare(b.product.name);
}

export interface ProductFilter {
  serviceType?: ServiceType;
  /** Network code, e.g. as returned by listNetworks. */
  network?: string;
  /** Biller code. */
  biller?: string;
}

export async function listProducts(
  db: DbExecutor,
  environment: SupplierEnvironment,
  filter: ProductFilter = {},
): Promise<CatalogueProduct[]> {
  const entries = await loadCatalogue(db, { environment, serviceType: filter.serviceType });
  return entries
    .filter((e) => e.sellable)
    .filter((e) => !filter.network || e.network?.code === filter.network)
    .filter((e) => !filter.biller || e.biller?.code === filter.biller)
    .sort(compareForDisplay)
    .map(toCatalogueProduct);
}

export async function getProduct(db: DbExecutor, environment: SupplierEnvironment, slug: string): Promise<CatalogueProduct> {
  const [entry] = await loadCatalogue(db, { environment, slug });
  // Unknown and unavailable products look the same to customers.
  if (!entry || !entry.sellable) throw new ApiError(404, "NOT_FOUND", "This product is not available.");
  return toCatalogueProduct(entry);
}

export async function listCategories(db: DbExecutor, environment: SupplierEnvironment): Promise<CatalogueCategory[]> {
  const [categories, entries] = await Promise.all([
    db
      .select()
      .from(serviceCategories)
      .where(eq(serviceCategories.isActive, true))
      .orderBy(serviceCategories.sortOrder),
    loadCatalogue(db, { environment }),
  ]);
  const counts = new Map<string, number>();
  for (const e of entries) if (e.sellable) counts.set(e.product.serviceType, (counts.get(e.product.serviceType) ?? 0) + 1);
  return categories.map((c) => ({
    code: c.code,
    name: c.name,
    description: c.description,
    productCount: counts.get(c.code) ?? 0,
  }));
}

/** Networks that have at least one sellable product (optionally of one service type). */
export async function listNetworks(
  db: DbExecutor,
  environment: SupplierEnvironment,
  serviceType?: Extract<ServiceType, "DATA" | "AIRTIME">,
): Promise<CatalogueNetwork[]> {
  const entries = await loadCatalogue(db, { environment, serviceType });
  const byCode = new Map<string, CatalogueNetwork>();
  for (const e of entries) {
    if (!e.sellable || !e.network) continue;
    const n = byCode.get(e.network.code) ?? { code: e.network.code, name: e.network.name, productCount: 0 };
    n.productCount += 1;
    byCode.set(n.code, n);
  }
  return [...byCode.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** Billers that have at least one sellable product (optionally of one kind). */
export async function listBillers(
  db: DbExecutor,
  environment: SupplierEnvironment,
  kind?: "CABLE_TV" | "ELECTRICITY",
): Promise<CatalogueBiller[]> {
  const entries = await loadCatalogue(db, { environment, serviceType: kind });
  const byCode = new Map<string, CatalogueBiller>();
  for (const e of entries) {
    if (!e.sellable || !e.biller) continue;
    const key = `${e.biller.kind}:${e.biller.code}`;
    const b = byCode.get(key) ?? {
      code: e.biller.code,
      name: e.biller.name,
      kind: e.biller.kind,
      supportsPrepaid: e.biller.supportsPrepaid,
      supportsPostpaid: e.biller.supportsPostpaid,
      productCount: 0,
    };
    b.productCount += 1;
    byCode.set(key, b);
  }
  return [...byCode.values()].sort((a, b) => a.name.localeCompare(b.name));
}
