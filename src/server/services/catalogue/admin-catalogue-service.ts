import "server-only";
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { ServiceType } from "@/lib/catalogue/types";
import type { UserRole } from "@/server/auth/rbac";
import { adminAuditLogs, networks, billers, providerProducts, serviceProducts, serviceProviders } from "@/server/db/schema";
import type { Database, DbExecutor } from "@/server/db/types";
import { ApiError } from "@/server/http/response";
import { loadCatalogue, type CatalogueEntry, type SupplierEnvironment } from "./catalogue-service";
import { priceProduct, type PricingConfig, type UnpriceableReason } from "./pricing";

/**
 * Staff catalogue management. Every change:
 *  - runs in one transaction with the product row locked;
 *  - is written to admin_audit_logs with before/after values and a reason;
 *  - is refused if it would sell below the supplier's current cost.
 * Routes guard these with the catalogue.manage / pricing.manage permissions.
 */

export interface StaffActor {
  /** null only for operator scripts run on the server (recorded with their user agent). */
  userId: string | null;
  role: UserRole;
  ipHash: string | null;
  userAgent: string | null;
}

export type PricingInput =
  | { pricingMode: "COST_PLUS_BPS"; markupBps: number }
  | { pricingMode: "FIXED_PRICE"; fixedPriceKobo: bigint }
  | { pricingMode: "FACE_VALUE"; minAmountKobo: bigint; maxAmountKobo: bigint };

const UNPRICEABLE_MESSAGES: Record<UnpriceableReason, string> = {
  NO_COST: "No available supplier offer to price this product against.",
  BELOW_COST: "This price is below the supplier's current cost.",
  MISCONFIGURED: "The pricing settings are incomplete or invalid.",
};

function toConfig(input: PricingInput): PricingConfig {
  return {
    pricingMode: input.pricingMode,
    markupBps: input.pricingMode === "COST_PLUS_BPS" ? input.markupBps : null,
    fixedPriceKobo: input.pricingMode === "FIXED_PRICE" ? input.fixedPriceKobo : null,
    minAmountKobo: input.pricingMode === "FACE_VALUE" ? input.minAmountKobo : null,
    maxAmountKobo: input.pricingMode === "FACE_VALUE" ? input.maxAmountKobo : null,
  };
}

type ProductRow = typeof serviceProducts.$inferSelect;

/** JSON-safe snapshot of the fields an audit entry records. */
function snapshot(p: ProductRow) {
  return {
    name: p.name,
    slug: p.slug,
    pricingMode: p.pricingMode,
    markupBps: p.markupBps,
    fixedPriceKobo: p.fixedPriceKobo?.toString() ?? null,
    minAmountKobo: p.minAmountKobo?.toString() ?? null,
    maxAmountKobo: p.maxAmountKobo?.toString() ?? null,
    isActive: p.isActive,
    isFeatured: p.isFeatured,
    sortOrder: p.sortOrder,
  };
}

async function audit(
  tx: DbExecutor,
  actor: StaffActor,
  action: string,
  productId: string,
  reason: string,
  before: ProductRow | null,
  after: ProductRow,
) {
  await tx.insert(adminAuditLogs).values({
    actorUserId: actor.userId,
    actorRole: actor.role,
    action,
    targetType: "service_product",
    targetId: productId,
    reason,
    before: before ? snapshot(before) : null,
    after: snapshot(after),
    ipHash: actor.ipHash,
    userAgent: actor.userAgent?.slice(0, 300) ?? null,
  });
}

async function lockProduct(tx: DbExecutor, productId: string): Promise<ProductRow> {
  const [row] = await tx.select().from(serviceProducts).where(eq(serviceProducts.id, productId)).for("update");
  if (!row) throw new ApiError(404, "NOT_FOUND", "Product not found.");
  return row;
}

async function entryFor(tx: DbExecutor, environment: SupplierEnvironment, productId: string): Promise<CatalogueEntry> {
  const [entry] = await loadCatalogue(tx, { environment, productIds: [productId] });
  if (!entry) throw new ApiError(404, "NOT_FOUND", "Product not found.");
  return entry;
}

// ─── Read models ────────────────────────────────────────────────────────────

export interface AdminProduct {
  id: string;
  slug: string;
  name: string;
  serviceType: ServiceType;
  target: { kind: "network" | "biller"; code: string; name: string; active: boolean } | null;
  isActive: boolean;
  isFeatured: boolean;
  sortOrder: number;
  sellable: boolean;
  pricingMode: ProductRow["pricingMode"];
  markupBps: number | null;
  fixedPriceKobo: string | null;
  minAmountKobo: string | null;
  maxAmountKobo: string | null;
  price:
    | { ok: true; type: "FIXED"; priceKobo: string; costKobo: string; marginKobo: string }
    | { ok: true; type: "RANGE"; minKobo: string; maxKobo: string; discountBps: number }
    | { ok: false; reason: UnpriceableReason; message: string };
  bestOffer: {
    providerCode: string;
    providerProductCode: string;
    costKobo: string | null;
    costDiscountBps: number | null;
    lastSyncedAt: string;
  } | null;
  offerCount: number;
  priceUpdatedAt: string | null;
  updatedAt: string;
}

export function toAdminProduct(e: CatalogueEntry): AdminProduct {
  const p = e.product;
  const best = e.offers[0];
  return {
    id: p.id,
    slug: p.slug,
    name: p.name,
    serviceType: p.serviceType,
    target: e.network
      ? { kind: "network", code: e.network.code, name: e.network.name, active: e.network.isActive }
      : e.biller
        ? { kind: "biller", code: e.biller.code, name: e.biller.name, active: e.biller.isActive }
        : null,
    isActive: p.isActive,
    isFeatured: p.isFeatured,
    sortOrder: p.sortOrder,
    sellable: e.sellable,
    pricingMode: p.pricingMode,
    markupBps: p.markupBps,
    fixedPriceKobo: p.fixedPriceKobo?.toString() ?? null,
    minAmountKobo: p.minAmountKobo?.toString() ?? null,
    maxAmountKobo: p.maxAmountKobo?.toString() ?? null,
    price: !e.pricing.ok
      ? { ok: false, reason: e.pricing.reason, message: UNPRICEABLE_MESSAGES[e.pricing.reason] }
      : e.pricing.price.type === "FIXED"
        ? {
            ok: true,
            type: "FIXED",
            priceKobo: e.pricing.price.priceKobo.toString(),
            costKobo: e.pricing.price.costKobo.toString(),
            marginKobo: e.pricing.price.marginKobo.toString(),
          }
        : {
            ok: true,
            type: "RANGE",
            minKobo: e.pricing.price.minKobo.toString(),
            maxKobo: e.pricing.price.maxKobo.toString(),
            discountBps: e.pricing.price.discountBps,
          },
    bestOffer: best
      ? {
          providerCode: best.providerCode,
          providerProductCode: best.providerProductCode,
          costKobo: best.costKobo?.toString() ?? null,
          costDiscountBps: best.costDiscountBps,
          lastSyncedAt: best.lastSyncedAt.toISOString(),
        }
      : null,
    offerCount: e.offers.length,
    priceUpdatedAt: p.priceUpdatedAt?.toISOString() ?? null,
    updatedAt: p.updatedAt.toISOString(),
  };
}

export async function listAdminProducts(
  db: DbExecutor,
  environment: SupplierEnvironment,
  filter: { serviceType?: ServiceType; status?: "active" | "inactive" | "all" } = {},
): Promise<AdminProduct[]> {
  const entries = await loadCatalogue(db, { environment, serviceType: filter.serviceType });
  const status = filter.status ?? "all";
  return entries
    .filter((e) => status === "all" || (status === "active" ? e.product.isActive : !e.product.isActive))
    .sort((a, b) => a.product.serviceType.localeCompare(b.product.serviceType) || a.product.name.localeCompare(b.product.name))
    .map(toAdminProduct);
}

export interface AdminProviderProduct {
  id: string;
  providerCode: string;
  providerEnvironment: SupplierEnvironment;
  providerProductCode: string;
  serviceType: ServiceType;
  name: string;
  target: { kind: "network" | "biller"; code: string; name: string } | null;
  costKobo: string | null;
  costDiscountBps: number | null;
  isAvailable: boolean;
  mappedProductId: string | null;
  lastSyncedAt: string;
}

/** Supplier products, e.g. to pick ones that are not yet on sale. */
export async function listProviderProducts(
  db: DbExecutor,
  filter: { unmappedOnly?: boolean; serviceType?: ServiceType } = {},
): Promise<AdminProviderProduct[]> {
  const where = [];
  if (filter.unmappedOnly) where.push(isNull(providerProducts.serviceProductId));
  if (filter.serviceType) where.push(eq(providerProducts.serviceType, filter.serviceType));
  const rows = await db
    .select({
      pp: providerProducts,
      providerCode: serviceProviders.code,
      providerEnvironment: serviceProviders.environment,
      network: { code: networks.code, name: networks.name },
      biller: { code: billers.code, name: billers.name },
    })
    .from(providerProducts)
    .innerJoin(serviceProviders, eq(serviceProviders.id, providerProducts.providerId))
    .leftJoin(networks, eq(networks.id, providerProducts.networkId))
    .leftJoin(billers, eq(billers.id, providerProducts.billerId))
    .where(where.length ? and(...where) : undefined)
    .orderBy(asc(serviceProviders.code), asc(providerProducts.serviceType), asc(providerProducts.name))
    .limit(1000);
  return rows.map(({ pp, providerCode, providerEnvironment, network, biller }) => ({
    id: pp.id,
    providerCode,
    providerEnvironment,
    providerProductCode: pp.providerProductCode,
    serviceType: pp.serviceType,
    name: pp.name,
    target: network ? { kind: "network", ...network } : biller ? { kind: "biller", ...biller } : null,
    costKobo: pp.costKobo?.toString() ?? null,
    costDiscountBps: pp.costDiscountBps,
    isAvailable: pp.isAvailable,
    mappedProductId: pp.serviceProductId,
    lastSyncedAt: pp.lastSyncedAt.toISOString(),
  }));
}

// ─── Mutations ──────────────────────────────────────────────────────────────

export function slugify(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

export interface CreateProductInput {
  providerProductId: string;
  name?: string;
  description?: string;
  slug?: string;
  dataVolumeMb?: number;
  validityDays?: number;
  validityLabel?: string;
  pricing: PricingInput;
  reason: string;
}

/**
 * Put a supplier product on the retail catalogue. The new product starts
 * INACTIVE so it can be reviewed before customers see it.
 */
export async function createProductFromSupplier(
  db: Database,
  environment: SupplierEnvironment,
  actor: StaffActor,
  input: CreateProductInput,
  now: Date,
): Promise<AdminProduct> {
  const productId = await db.transaction(async (tx) => {
    const [pp] = await tx
      .select({ pp: providerProducts, networkCode: networks.code, billerCode: billers.code })
      .from(providerProducts)
      .leftJoin(networks, eq(networks.id, providerProducts.networkId))
      .leftJoin(billers, eq(billers.id, providerProducts.billerId))
      .where(eq(providerProducts.id, input.providerProductId))
      .for("update", { of: providerProducts });
    if (!pp) throw new ApiError(404, "NOT_FOUND", "Supplier product not found.");
    if (pp.pp.serviceProductId) throw new ApiError(409, "CONFLICT", "This supplier product is already on the catalogue.");

    const isPhone = pp.pp.serviceType === "DATA" || pp.pp.serviceType === "AIRTIME";
    if (isPhone ? !pp.pp.networkId : !pp.pp.billerId) {
      throw new ApiError(422, "MISCONFIGURED_PRODUCT", "The supplier product has no network or biller.");
    }

    // Reject below-cost prices up front, against this supplier's cost.
    const config = toConfig(input.pricing);
    const check = priceProduct(config, { costKobo: pp.pp.costKobo, costDiscountBps: pp.pp.costDiscountBps });
    if (!check.ok && check.reason === "BELOW_COST") {
      throw new ApiError(422, "PRICE_BELOW_COST", UNPRICEABLE_MESSAGES.BELOW_COST);
    }

    const name = input.name ?? pp.pp.name;
    const slug = input.slug ?? slugify(`${pp.networkCode ?? pp.billerCode ?? ""} ${name}`);
    if (!/^[a-z0-9](?:[a-z0-9-]{0,78}[a-z0-9])?$/.test(slug)) {
      throw new ApiError(400, "VALIDATION_FAILED", "Choose a slug made of lowercase letters, numbers and dashes.");
    }
    const [taken] = await tx.select({ id: serviceProducts.id }).from(serviceProducts).where(eq(serviceProducts.slug, slug));
    if (taken) throw new ApiError(409, "CONFLICT", `The slug "${slug}" is already used. Choose another.`);

    const [created] = await tx
      .insert(serviceProducts)
      .values({
        serviceType: pp.pp.serviceType,
        networkId: isPhone ? pp.pp.networkId : null,
        billerId: isPhone ? null : pp.pp.billerId,
        slug,
        name,
        description: input.description ?? pp.pp.description,
        dataVolumeMb: input.dataVolumeMb ?? null,
        validityDays: input.validityDays ?? null,
        validityLabel: input.validityLabel ?? pp.pp.validityLabel,
        ...config,
        currency: pp.pp.currency,
        isActive: false,
        priceUpdatedByUserId: actor.userId,
        priceUpdatedAt: now,
      })
      .returning();
    if (!created) throw new Error("insert returned no row");

    await tx
      .update(providerProducts)
      .set({ serviceProductId: created.id })
      .where(eq(providerProducts.id, pp.pp.id));
    await audit(tx, actor, "catalogue.product.created", created.id, input.reason, null, created);
    return created.id;
  });

  return toAdminProduct(await entryFor(db, environment, productId));
}

/** Change how a product is priced. Refused if it would sell below cost. */
export async function updateProductPricing(
  db: Database,
  environment: SupplierEnvironment,
  actor: StaffActor,
  productId: string,
  input: { pricing: PricingInput; reason: string },
  now: Date,
): Promise<AdminProduct> {
  await db.transaction(async (tx) => {
    const before = await lockProduct(tx, productId);
    const entry = await entryFor(tx, environment, productId);
    const best = entry.offers[0];
    const config = toConfig(input.pricing);
    const result = priceProduct(config, best ? { costKobo: best.costKobo, costDiscountBps: best.costDiscountBps } : null);

    if (!result.ok && result.reason === "BELOW_COST") {
      throw new ApiError(422, "PRICE_BELOW_COST", UNPRICEABLE_MESSAGES.BELOW_COST, {
        costKobo: best?.costKobo?.toString() ?? null,
      });
    }
    // An active product must stay sellable; deactivate it first to stage changes.
    if (!result.ok && before.isActive) {
      throw new ApiError(422, "PRODUCT_UNAVAILABLE", UNPRICEABLE_MESSAGES[result.reason], { reason: result.reason });
    }

    const [after] = await tx
      .update(serviceProducts)
      .set({ ...config, priceUpdatedByUserId: actor.userId, priceUpdatedAt: now })
      .where(eq(serviceProducts.id, productId))
      .returning();
    await audit(tx, actor, "catalogue.product.pricing_updated", productId, input.reason, before, after!);
  });
  return toAdminProduct(await entryFor(db, environment, productId));
}

export interface StatusInput {
  isActive?: boolean;
  isFeatured?: boolean;
  sortOrder?: number;
  reason: string;
}

/** Activate / deactivate / feature a product. Activation needs a valid price. */
export async function updateProductStatus(
  db: Database,
  environment: SupplierEnvironment,
  actor: StaffActor,
  productId: string,
  input: StatusInput,
): Promise<AdminProduct> {
  await db.transaction(async (tx) => {
    const before = await lockProduct(tx, productId);
    if (input.isActive === true && !before.isActive) {
      const entry = await entryFor(tx, environment, productId);
      if (!entry.pricing.ok) {
        throw new ApiError(422, "PRODUCT_UNAVAILABLE", UNPRICEABLE_MESSAGES[entry.pricing.reason], {
          reason: entry.pricing.reason,
        });
      }
    }
    const patch: Partial<ProductRow> = {};
    if (input.isActive !== undefined) patch.isActive = input.isActive;
    if (input.isFeatured !== undefined) patch.isFeatured = input.isFeatured;
    if (input.sortOrder !== undefined) patch.sortOrder = input.sortOrder;

    const [after] = await tx.update(serviceProducts).set(patch).where(eq(serviceProducts.id, productId)).returning();
    await audit(tx, actor, "catalogue.product.status_updated", productId, input.reason, before, after!);
  });
  return toAdminProduct(await entryFor(db, environment, productId));
}

/** Change the customer-facing name. Slug, prices and supplier mapping are unchanged. */
export async function renameProduct(
  db: Database,
  environment: SupplierEnvironment,
  actor: StaffActor,
  productId: string,
  input: { name: string; reason: string },
): Promise<AdminProduct> {
  const name = input.name.trim();
  if (name.length < 2 || name.length > 120) throw new ApiError(400, "VALIDATION_FAILED", "Choose a name of 2 to 120 characters.");
  await db.transaction(async (tx) => {
    const before = await lockProduct(tx, productId);
    if (before.name === name) return;
    const [after] = await tx.update(serviceProducts).set({ name }).where(eq(serviceProducts.id, productId)).returning();
    await audit(tx, actor, "catalogue.product.renamed", productId, input.reason, before, after!);
  });
  return toAdminProduct(await entryFor(db, environment, productId));
}

/** For tests and reports. */
export async function countAuditEntries(db: DbExecutor, productId: string): Promise<number> {
  const [r] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(adminAuditLogs)
    .where(and(eq(adminAuditLogs.targetType, "service_product"), eq(adminAuditLogs.targetId, productId)));
  return r?.n ?? 0;
}
