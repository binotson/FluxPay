import { describe, expect, it } from "vitest";
import { ceilToNaira, priceAmount, priceProduct, type PricingConfig } from "./pricing";

const base: PricingConfig = {
  pricingMode: "COST_PLUS_BPS",
  markupBps: null,
  fixedPriceKobo: null,
  minAmountKobo: null,
  maxAmountKobo: null,
};

describe("ceilToNaira", () => {
  it("rounds up to the next whole naira", () => {
    expect(ceilToNaira(0n)).toBe(0n);
    expect(ceilToNaira(100n)).toBe(100n);
    expect(ceilToNaira(101n)).toBe(200n);
    expect(ceilToNaira(199n)).toBe(200n);
  });
});

describe("COST_PLUS_BPS", () => {
  it("adds the markup and never rounds the margin down", () => {
    // ₦1,000.00 cost + 2.5% = ₦1,025.00
    const r = priceProduct({ ...base, markupBps: 250 }, { costKobo: 100_000n, costDiscountBps: null });
    expect(r).toEqual({
      ok: true,
      price: { type: "FIXED", priceKobo: 102_500n, costKobo: 100_000n, marginKobo: 2_500n },
    });

    // ₦999.99 + 1.5% = ₦1,014.99… → ₦1,015.00
    const odd = priceProduct({ ...base, markupBps: 150 }, { costKobo: 99_999n, costDiscountBps: null });
    expect(odd.ok && odd.price.type === "FIXED" && odd.price.priceKobo).toBe(101_500n);
  });

  it("allows a zero markup", () => {
    const r = priceProduct({ ...base, markupBps: 0 }, { costKobo: 50_000n, costDiscountBps: null });
    expect(r.ok && r.price.type === "FIXED" && r.price.marginKobo).toBe(0n);
  });

  it("is unpriceable without a cost or a valid markup", () => {
    expect(priceProduct({ ...base, markupBps: 100 }, null)).toEqual({ ok: false, reason: "NO_COST" });
    expect(priceProduct({ ...base, markupBps: 100 }, { costKobo: null, costDiscountBps: 300 })).toEqual({
      ok: false,
      reason: "NO_COST",
    });
    expect(priceProduct({ ...base, markupBps: 100 }, { costKobo: 0n, costDiscountBps: null })).toEqual({
      ok: false,
      reason: "NO_COST",
    });
    expect(priceProduct({ ...base, markupBps: null }, { costKobo: 100n, costDiscountBps: null })).toEqual({
      ok: false,
      reason: "MISCONFIGURED",
    });
    expect(priceProduct({ ...base, markupBps: 10_001 }, { costKobo: 100n, costDiscountBps: null })).toEqual({
      ok: false,
      reason: "MISCONFIGURED",
    });
    expect(priceProduct({ ...base, markupBps: 1.5 }, { costKobo: 100n, costDiscountBps: null })).toEqual({
      ok: false,
      reason: "MISCONFIGURED",
    });
  });
});

describe("FIXED_PRICE", () => {
  const fixed = (price: bigint): PricingConfig => ({ ...base, pricingMode: "FIXED_PRICE", fixedPriceKobo: price });

  it("uses the admin price and reports the margin", () => {
    expect(priceProduct(fixed(120_000n), { costKobo: 100_000n, costDiscountBps: null })).toEqual({
      ok: true,
      price: { type: "FIXED", priceKobo: 120_000n, costKobo: 100_000n, marginKobo: 20_000n },
    });
  });

  it("allows selling at cost but never below it", () => {
    expect(priceProduct(fixed(100_000n), { costKobo: 100_000n, costDiscountBps: null }).ok).toBe(true);
    expect(priceProduct(fixed(99_999n), { costKobo: 100_000n, costDiscountBps: null })).toEqual({
      ok: false,
      reason: "BELOW_COST",
    });
  });

  it("needs a known cost to prove it is not a loss", () => {
    expect(priceProduct(fixed(100_000n), { costKobo: null, costDiscountBps: 200 })).toEqual({
      ok: false,
      reason: "NO_COST",
    });
  });
});

describe("FACE_VALUE", () => {
  const range = (min: bigint | null, max: bigint | null): PricingConfig => ({
    ...base,
    pricingMode: "FACE_VALUE",
    minAmountKobo: min,
    maxAmountKobo: max,
  });

  it("offers a whole-naira range with the supplier discount as margin", () => {
    const r = priceProduct(range(5_000n, 5_000_000n), { costKobo: null, costDiscountBps: 300 });
    expect(r).toEqual({
      ok: true,
      price: { type: "RANGE", minKobo: 5_000n, maxKobo: 5_000_000n, stepKobo: 100n, discountBps: 300 },
    });
    if (!r.ok) throw new Error("unreachable");

    expect(priceAmount(r.price, 100_000n)).toEqual({
      ok: true,
      priceKobo: 100_000n,
      costKobo: 97_000n,
      marginKobo: 3_000n,
    });
    expect(priceAmount(r.price, 4_900n)).toEqual({ ok: false, reason: "OUT_OF_RANGE" });
    expect(priceAmount(r.price, 5_000_100n)).toEqual({ ok: false, reason: "OUT_OF_RANGE" });
    expect(priceAmount(r.price, 10_050n)).toEqual({ ok: false, reason: "INVALID_STEP" });
  });

  it("accepts a zero discount (no margin, never a loss)", () => {
    const r = priceProduct(range(5_000n, 10_000n), { costKobo: null, costDiscountBps: 0 });
    expect(r.ok).toBe(true);
    if (r.ok) expect(priceAmount(r.price, 5_000n)).toMatchObject({ ok: true, marginKobo: 0n, costKobo: 5_000n });
  });

  it("is unpriceable without a valid range or discount", () => {
    const supplier = { costKobo: null, costDiscountBps: 100 };
    expect(priceProduct(range(null, 10_000n), supplier)).toEqual({ ok: false, reason: "MISCONFIGURED" });
    expect(priceProduct(range(10_000n, 5_000n), supplier)).toEqual({ ok: false, reason: "MISCONFIGURED" });
    expect(priceProduct(range(5_050n, 10_000n), supplier)).toEqual({ ok: false, reason: "MISCONFIGURED" });
    expect(priceProduct(range(5_000n, 10_000n), { costKobo: null, costDiscountBps: null })).toEqual({
      ok: false,
      reason: "NO_COST",
    });
    expect(priceProduct(range(5_000n, 10_000n), { costKobo: null, costDiscountBps: 10_001 })).toEqual({
      ok: false,
      reason: "NO_COST",
    });
  });

  it("refuses amount pricing for fixed products", () => {
    const r = priceProduct({ ...base, markupBps: 0 }, { costKobo: 100n, costDiscountBps: null });
    if (!r.ok) throw new Error("unreachable");
    expect(priceAmount(r.price, 100n)).toEqual({ ok: false, reason: "NOT_A_RANGE" });
  });
});
