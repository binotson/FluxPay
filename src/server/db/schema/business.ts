import { sql } from "drizzle-orm";
import { bigint, boolean, check, index, integer, pgTable, text, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import {
  commissionStatus,
  createdAt,
  discountType,
  id,
  kobo,
  referralStatus,
  resellerStatus,
  rewardTransactionType,
  serviceType,
  timestamps,
  tstz,
} from "./_shared";
import { users } from "./identity";
import { serviceProducts } from "./marketplace";
import { orders } from "./orders";

export const referrals = pgTable(
  "referrals",
  {
    id: id(),
    referrerUserId: uuid("referrer_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    referredUserId: uuid("referred_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    codeUsed: text("code_used").notNull(),
    status: referralStatus("status").notNull().default("PENDING"),
    qualifiedAt: tstz("qualified_at"),
    qualifyingOrderId: uuid("qualifying_order_id").references(() => orders.id, { onDelete: "set null" }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("referrals_referred_uq").on(t.referredUserId),
    index("referrals_referrer_idx").on(t.referrerUserId),
    check("referrals_not_self_ck", sql`${t.referrerUserId} <> ${t.referredUserId}`),
  ],
);

/** Loyalty points — not money, kept outside the wallet ledger. */
export const rewardAccounts = pgTable(
  "reward_accounts",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    pointsBalance: bigint("points_balance", { mode: "bigint" }).notNull().default(sql`0`),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("reward_accounts_user_uq").on(t.userId),
    check("reward_accounts_balance_ck", sql`${t.pointsBalance} >= 0`),
  ],
);

/** Append-only points journal. */
export const rewardTransactions = pgTable(
  "reward_transactions",
  {
    id: id(),
    rewardAccountId: uuid("reward_account_id")
      .notNull()
      .references(() => rewardAccounts.id, { onDelete: "restrict" }),
    type: rewardTransactionType("type").notNull(),
    /** Signed: positive = earned, negative = spent/expired. */
    points: bigint("points", { mode: "bigint" }).notNull(),
    balanceAfter: bigint("balance_after", { mode: "bigint" }).notNull(),
    reference: text("reference").notNull(),
    referralId: uuid("referral_id").references(() => referrals.id, { onDelete: "restrict" }),
    orderId: uuid("order_id").references(() => orders.id, { onDelete: "restrict" }),
    description: text("description").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("reward_transactions_reference_uq").on(t.reference),
    index("reward_transactions_account_idx").on(t.rewardAccountId, t.createdAt),
    check("reward_transactions_points_ck", sql`${t.points} <> 0`),
    check("reward_transactions_balance_ck", sql`${t.balanceAfter} >= 0`),
  ],
);

export const promoCodes = pgTable(
  "promo_codes",
  {
    id: id(),
    code: text("code").notNull(),
    description: text("description"),
    discountType: discountType("discount_type").notNull(),
    /** Basis points for PERCENT_BPS, kobo for FIXED_KOBO. */
    discountValue: bigint("discount_value", { mode: "bigint" }).notNull(),
    maxDiscountKobo: kobo("max_discount_kobo"),
    minOrderKobo: kobo("min_order_kobo"),
    serviceType: serviceType("service_type"),
    startsAt: tstz("starts_at").notNull(),
    endsAt: tstz("ends_at"),
    usageLimit: integer("usage_limit"),
    perUserLimit: integer("per_user_limit").notNull().default(1),
    isActive: boolean("is_active").notNull().default(false),
    createdByUserId: uuid("created_by_user_id").references(() => users.id, { onDelete: "set null" }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("promo_codes_code_uq").on(t.code),
    check("promo_codes_code_ck", sql`${t.code} ~ '^[A-Z0-9_-]{3,32}$'`),
    check("promo_codes_value_ck", sql`${t.discountValue} > 0`),
    check("promo_codes_bps_ck", sql`${t.discountType} <> 'PERCENT_BPS' OR ${t.discountValue} <= 10000`),
    check("promo_codes_window_ck", sql`${t.endsAt} IS NULL OR ${t.endsAt} > ${t.startsAt}`),
    check("promo_codes_limits_ck", sql`(${t.usageLimit} IS NULL OR ${t.usageLimit} > 0) AND ${t.perUserLimit} > 0`),
  ],
);

export const promoRedemptions = pgTable(
  "promo_redemptions",
  {
    id: id(),
    promoCodeId: uuid("promo_code_id")
      .notNull()
      .references(() => promoCodes.id, { onDelete: "restrict" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "restrict" }),
    discountKobo: kobo("discount_kobo").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("promo_redemptions_order_uq").on(t.orderId),
    index("promo_redemptions_promo_user_idx").on(t.promoCodeId, t.userId),
    check("promo_redemptions_discount_ck", sql`${t.discountKobo} > 0`),
  ],
);

export const resellerProfiles = pgTable(
  "reseller_profiles",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    businessName: text("business_name").notNull(),
    businessPhone: text("business_phone"),
    businessAddress: text("business_address"),
    /** Corporate Affairs Commission registration number, if provided. */
    cacNumber: text("cac_number"),
    tier: text("tier").notNull().default("STANDARD"),
    status: resellerStatus("status").notNull().default("PENDING"),
    reviewedByUserId: uuid("reviewed_by_user_id").references(() => users.id, { onDelete: "set null" }),
    reviewedAt: tstz("reviewed_at"),
    rejectionReason: text("rejection_reason"),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("reseller_profiles_user_uq").on(t.userId),
    index("reseller_profiles_status_idx").on(t.status),
  ],
);

/** Wholesale price per reseller tier per product. */
export const resellerPricing = pgTable(
  "reseller_pricing",
  {
    id: id(),
    tier: text("tier").notNull(),
    serviceProductId: uuid("service_product_id")
      .notNull()
      .references(() => serviceProducts.id, { onDelete: "cascade" }),
    priceKobo: kobo("price_kobo"),
    discountBps: integer("discount_bps"),
    isActive: boolean("is_active").notNull().default(true),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("reseller_pricing_tier_product_uq").on(t.tier, t.serviceProductId),
    check(
      "reseller_pricing_value_ck",
      sql`(${t.priceKobo} IS NOT NULL AND ${t.priceKobo} > 0 AND ${t.discountBps} IS NULL)
        OR (${t.discountBps} IS NOT NULL AND ${t.discountBps} BETWEEN 0 AND 10000 AND ${t.priceKobo} IS NULL)`,
    ),
  ],
);

/** Commission accounting — separate from customer wallet balances. */
export const resellerCommissions = pgTable(
  "reseller_commissions",
  {
    id: id(),
    resellerProfileId: uuid("reseller_profile_id")
      .notNull()
      .references(() => resellerProfiles.id, { onDelete: "restrict" }),
    orderId: uuid("order_id")
      .notNull()
      .references(() => orders.id, { onDelete: "restrict" }),
    amountKobo: kobo("amount_kobo").notNull(),
    status: commissionStatus("status").notNull().default("ACCRUED"),
    settlementReference: text("settlement_reference"),
    settledAt: tstz("settled_at"),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("reseller_commissions_order_uq").on(t.orderId),
    index("reseller_commissions_reseller_idx").on(t.resellerProfileId, t.status),
    check("reseller_commissions_amount_ck", sql`${t.amountKobo} >= 0`),
  ],
);
