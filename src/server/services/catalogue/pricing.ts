import { applyBps, KOBO_PER_NAIRA, type Kobo } from "@/lib/money";

/**
 * Retail pricing. Pure functions over bigint kobo: no floats, no I/O.
 *
 * Modes:
 *  - COST_PLUS_BPS: supplier cost + markup (basis points), rounded UP to
 *    the whole naira so the margin is never less than configured.
 *  - FIXED_PRICE:   admin-set price. Never sold below the current supplier
 *    cost: if the cost rises above it, the product stops being sellable.
 *  - FACE_VALUE:    the customer pays the amount they choose (airtime,
 *    electricity), within an admin-set range, in whole naira. Our margin is
 *    the supplier's discount on face value.
 */

export type PricingMode = "COST_PLUS_BPS" | "FIXED_PRICE" | "FACE_VALUE";

export interface PricingConfig {
  pricingMode: PricingMode;
  markupBps: number | null;
  fixedPriceKobo: Kobo | null;
  minAmountKobo: Kobo | null;
  maxAmountKobo: Kobo | null;
}

/** What fulfilling the product costs FluxPay, from the chosen supplier product. */
export interface SupplierCost {
  /** Cost of a fixed-price product (bundle/plan). */
  costKobo: Kobo | null;
  /** Supplier discount on face value (airtime/electricity). */
  costDiscountBps: number | null;
}

export const FACE_VALUE_STEP_KOBO = KOBO_PER_NAIRA;

export type UnpriceableReason =
  /** No usable supplier cost for this mode. */
  | "NO_COST"
  /** Fixed price is below the supplier's current cost. */
  | "BELOW_COST"
  /** Required configuration is missing or inconsistent. */
  | "MISCONFIGURED";

export type RetailPrice =
  | { type: "FIXED"; priceKobo: Kobo; costKobo: Kobo; marginKobo: Kobo }
  | { type: "RANGE"; minKobo: Kobo; maxKobo: Kobo; stepKobo: Kobo; discountBps: number };

export type PricingResult = { ok: true; price: RetailPrice } | { ok: false; reason: UnpriceableReason };

export function ceilToNaira(kobo: Kobo): Kobo {
  const rem = kobo % KOBO_PER_NAIRA;
  return rem === 0n ? kobo : kobo + (KOBO_PER_NAIRA - rem);
}

function validDiscount(bps: number | null): bps is number {
  return bps !== null && Number.isInteger(bps) && bps >= 0 && bps <= 10_000;
}

export function priceProduct(config: PricingConfig, supplier: SupplierCost | null): PricingResult {
  if (!supplier) return { ok: false, reason: "NO_COST" };

  switch (config.pricingMode) {
    case "COST_PLUS_BPS": {
      const cost = supplier.costKobo;
      if (cost === null || cost <= 0n) return { ok: false, reason: "NO_COST" };
      const markup = config.markupBps;
      if (markup === null || !Number.isInteger(markup) || markup < 0 || markup > 10_000) {
        return { ok: false, reason: "MISCONFIGURED" };
      }
      const priceKobo = ceilToNaira(cost + applyBps(cost, markup));
      return { ok: true, price: { type: "FIXED", priceKobo, costKobo: cost, marginKobo: priceKobo - cost } };
    }

    case "FIXED_PRICE": {
      const price = config.fixedPriceKobo;
      if (price === null || price <= 0n) return { ok: false, reason: "MISCONFIGURED" };
      const cost = supplier.costKobo;
      if (cost === null || cost <= 0n) return { ok: false, reason: "NO_COST" };
      if (price < cost) return { ok: false, reason: "BELOW_COST" };
      return { ok: true, price: { type: "FIXED", priceKobo: price, costKobo: cost, marginKobo: price - cost } };
    }

    case "FACE_VALUE": {
      const { minAmountKobo: min, maxAmountKobo: max } = config;
      if (min === null || max === null || min <= 0n || max < min) return { ok: false, reason: "MISCONFIGURED" };
      if (min % FACE_VALUE_STEP_KOBO !== 0n || max % FACE_VALUE_STEP_KOBO !== 0n) {
        return { ok: false, reason: "MISCONFIGURED" };
      }
      if (!validDiscount(supplier.costDiscountBps)) return { ok: false, reason: "NO_COST" };
      return {
        ok: true,
        price: { type: "RANGE", minKobo: min, maxKobo: max, stepKobo: FACE_VALUE_STEP_KOBO, discountBps: supplier.costDiscountBps },
      };
    }
  }
}

export type AmountCheck =
  | { ok: true; priceKobo: Kobo; costKobo: Kobo; marginKobo: Kobo }
  | { ok: false; reason: "OUT_OF_RANGE" | "INVALID_STEP" | "NOT_A_RANGE" };

/**
 * Price a customer-chosen amount for a FACE_VALUE product. The customer pays
 * the face value; our cost is face value less the supplier discount.
 */
export function priceAmount(price: RetailPrice, amountKobo: Kobo): AmountCheck {
  if (price.type !== "RANGE") return { ok: false, reason: "NOT_A_RANGE" };
  if (amountKobo < price.minKobo || amountKobo > price.maxKobo) return { ok: false, reason: "OUT_OF_RANGE" };
  if (amountKobo % price.stepKobo !== 0n) return { ok: false, reason: "INVALID_STEP" };
  const discount = applyBps(amountKobo, price.discountBps);
  return { ok: true, priceKobo: amountKobo, costKobo: amountKobo - discount, marginKobo: discount };
}
