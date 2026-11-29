import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import {
  billerKind,
  id,
  integrationEnvironment,
  kobo,
  pricingMode,
  serviceType,
  timestamps,
  tstz,
} from "./_shared";
import { users } from "./identity";

/** Top-level service categories (DATA, AIRTIME, CABLE_TV, ELECTRICITY). */
export const serviceCategories = pgTable(
  "service_categories",
  {
    id: id(),
    code: serviceType("code").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    isActive: boolean("is_active").notNull().default(true),
    sortOrder: integer("sort_order").notNull().default(0),
    ...timestamps(),
  },
  (t) => [uniqueIndex("service_categories_code_uq").on(t.code)],
);

/** Mobile network operators. */
export const networks = pgTable(
  "networks",
  {
    id: id(),
    /** Stable internal code, e.g. MTN, AIRTEL, GLO, 9MOBILE. */
    code: text("code").notNull(),
    name: text("name").notNull(),
    countryCode: text("country_code").notNull().default("NG"),
    isActive: boolean("is_active").notNull().default(true),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("networks_code_uq").on(t.code),
    check("networks_code_ck", sql`${t.code} ~ '^[A-Z0-9_]{2,32}$'`),
    check("networks_country_ck", sql`${t.countryCode} ~ '^[A-Z]{2}$'`),
  ],
);

/** Cable TV companies and electricity distribution companies (DISCOs). */
export const billers = pgTable(
  "billers",
  {
    id: id(),
    kind: billerKind("kind").notNull(),
    code: text("code").notNull(),
    name: text("name").notNull(),
    countryCode: text("country_code").notNull().default("NG"),
    supportsPrepaid: boolean("supports_prepaid").notNull().default(false),
    supportsPostpaid: boolean("supports_postpaid").notNull().default(false),
    isActive: boolean("is_active").notNull().default(true),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("billers_kind_code_uq").on(t.kind, t.code),
    check("billers_code_ck", sql`${t.code} ~ '^[A-Z0-9_]{2,32}$'`),
  ],
);

/** Upstream VTU suppliers FluxPay integrates with (e.g. VTUAgent). */
export const serviceProviders = pgTable(
  "service_providers",
  {
    id: id(),
    code: text("code").notNull(),
    name: text("name").notNull(),
    /** Key of the server-side adapter implementation. */
    adapter: text("adapter").notNull(),
    environment: integrationEnvironment("environment").notNull().default("TEST"),
    isActive: boolean("is_active").notNull().default(false),
    /** Lower = preferred when several providers offer a product. */
    priority: integer("priority").notNull().default(100),
    supportedServices: serviceType("supported_services").array().notNull().default(sql`'{}'`),
    lastHealthCheckAt: tstz("last_health_check_at"),
    lastHealthStatus: text("last_health_status"),
    lastCatalogueSyncAt: tstz("last_catalogue_sync_at"),
    ...timestamps(),
  },
  (t) => [uniqueIndex("service_providers_code_uq").on(t.code)],
);

/**
 * FluxPay's retail catalogue — what customers see and buy.
 * Products are mapped to one or more provider_products that fulfil them.
 */
export const serviceProducts = pgTable(
  "service_products",
  {
    id: id(),
    serviceType: serviceType("service_type").notNull(),
    networkId: uuid("network_id").references(() => networks.id, { onDelete: "restrict" }),
    billerId: uuid("biller_id").references(() => billers.id, { onDelete: "restrict" }),
    /** Stable public slug for URLs and AI tools. */
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    /** Data volume in megabytes for data bundles. */
    dataVolumeMb: integer("data_volume_mb"),
    validityDays: integer("validity_days"),
    /** Provider's validity text, verbatim, when not expressible in days. */
    validityLabel: text("validity_label"),
    pricingMode: pricingMode("pricing_mode").notNull(),
    /** For COST_PLUS_BPS: markup on provider cost, in basis points (100 = 1%). */
    markupBps: integer("markup_bps"),
    /** For FIXED_PRICE: retail price set by an admin. */
    fixedPriceKobo: kobo("fixed_price_kobo"),
    /** For FACE_VALUE products: allowed customer-chosen range. */
    minAmountKobo: kobo("min_amount_kobo"),
    maxAmountKobo: kobo("max_amount_kobo"),
    currency: text("currency").notNull().default("NGN"),
    isActive: boolean("is_active").notNull().default(false),
    isFeatured: boolean("is_featured").notNull().default(false),
    sortOrder: integer("sort_order").notNull().default(0),
    priceUpdatedByUserId: uuid("price_updated_by_user_id").references(() => users.id, {
      onDelete: "set null",
    }),
    priceUpdatedAt: tstz("price_updated_at"),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("service_products_slug_uq").on(t.slug),
    index("service_products_lookup_idx").on(t.serviceType, t.networkId, t.isActive),
    index("service_products_biller_idx").on(t.billerId),
    check("service_products_currency_ck", sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check("service_products_markup_ck", sql`${t.markupBps} IS NULL OR (${t.markupBps} >= 0 AND ${t.markupBps} <= 10000)`),
    check("service_products_fixed_price_ck", sql`${t.fixedPriceKobo} IS NULL OR ${t.fixedPriceKobo} > 0`),
    check(
      "service_products_amount_range_ck",
      sql`(${t.minAmountKobo} IS NULL OR ${t.minAmountKobo} > 0) AND (${t.maxAmountKobo} IS NULL OR ${t.minAmountKobo} IS NULL OR ${t.maxAmountKobo} >= ${t.minAmountKobo})`,
    ),
    check(
      "service_products_pricing_ck",
      sql`(${t.pricingMode} <> 'COST_PLUS_BPS' OR ${t.markupBps} IS NOT NULL)
        AND (${t.pricingMode} <> 'FIXED_PRICE' OR ${t.fixedPriceKobo} IS NOT NULL)`,
    ),
    check(
      "service_products_target_ck",
      sql`(${t.serviceType} IN ('DATA','AIRTIME') AND ${t.networkId} IS NOT NULL AND ${t.billerId} IS NULL)
        OR (${t.serviceType} IN ('CABLE_TV','ELECTRICITY') AND ${t.billerId} IS NOT NULL AND ${t.networkId} IS NULL)`,
    ),
  ],
);

/** A supplier's product as returned by its API. Never hand-invented. */
export const providerProducts = pgTable(
  "provider_products",
  {
    id: id(),
    providerId: uuid("provider_id")
      .notNull()
      .references(() => serviceProviders.id, { onDelete: "restrict" }),
    /** The supplier's own product / plan identifier. */
    providerProductCode: text("provider_product_code").notNull(),
    serviceProductId: uuid("service_product_id").references(() => serviceProducts.id, {
      onDelete: "set null",
    }),
    serviceType: serviceType("service_type").notNull(),
    networkId: uuid("network_id").references(() => networks.id, { onDelete: "restrict" }),
    billerId: uuid("biller_id").references(() => billers.id, { onDelete: "restrict" }),
    name: text("name").notNull(),
    description: text("description"),
    /** What FluxPay pays the supplier. Null for face-value products. */
    costKobo: kobo("cost_kobo"),
    /** Supplier discount on face value, in basis points (airtime/electricity). */
    costDiscountBps: integer("cost_discount_bps"),
    currency: text("currency").notNull().default("NGN"),
    validityLabel: text("validity_label"),
    isAvailable: boolean("is_available").notNull().default(true),
    /** Sanitised raw record from the supplier, for audit/debug. */
    raw: jsonb("raw"),
    lastSyncedAt: tstz("last_synced_at").notNull(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("provider_products_provider_code_uq").on(t.providerId, t.providerProductCode),
    index("provider_products_service_product_idx").on(t.serviceProductId),
    index("provider_products_lookup_idx").on(t.serviceType, t.networkId, t.isAvailable),
    check("provider_products_cost_ck", sql`${t.costKobo} IS NULL OR ${t.costKobo} >= 0`),
    check(
      "provider_products_discount_ck",
      sql`${t.costDiscountBps} IS NULL OR (${t.costDiscountBps} >= 0 AND ${t.costDiscountBps} <= 10000)`,
    ),
    check("provider_products_currency_ck", sql`${t.currency} ~ '^[A-Z]{3}$'`),
  ],
);

/** Customer's saved plans / beneficiaries for quick purchases. */
export const userFavourites = pgTable(
  "user_favourites",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    serviceType: serviceType("service_type").notNull(),
    serviceProductId: uuid("service_product_id").references(() => serviceProducts.id, {
      onDelete: "cascade",
    }),
    networkId: uuid("network_id").references(() => networks.id, { onDelete: "cascade" }),
    billerId: uuid("biller_id").references(() => billers.id, { onDelete: "cascade" }),
    /** Phone / smartcard / meter number. */
    destination: text("destination"),
    label: text("label"),
    ...timestamps(),
  },
  (t) => [index("user_favourites_user_idx").on(t.userId)],
);
