import { describe, expect, it } from "vitest";
import { applyBps, formatNaira, MoneyError, nairaToKobo, sumKobo, toKobo } from "./money";

describe("nairaToKobo", () => {
  it.each([
    ["0", 0n],
    ["1", 100n],
    ["1500", 150_000n],
    ["1,500.5", 150_050n],
    ["1500.05", 150_005n],
    ["  99.99 ", 9_999n],
    ["0.1", 10n],
  ])("parses %s", (input, expected) => {
    expect(nairaToKobo(input)).toBe(expected);
  });

  it.each(["-1", "1.234", "1e3", "abc", "", "1.", ".5", "NaN", "0x10"])("rejects %s", (input) => {
    expect(() => nairaToKobo(input)).toThrow(MoneyError);
  });

  it("avoids floating-point drift", () => {
    // 0.1 + 0.2 !== 0.3 in floats; kobo arithmetic is exact.
    expect(nairaToKobo("0.1") + nairaToKobo("0.2")).toBe(nairaToKobo("0.3"));
  });
});

describe("toKobo", () => {
  it("accepts integers and integer strings", () => {
    expect(toKobo(150)).toBe(150n);
    expect(toKobo("9007199254740993")).toBe(9_007_199_254_740_993n);
  });
  it("rejects fractional numbers and unsafe integers", () => {
    expect(() => toKobo(1.5)).toThrow(MoneyError);
    expect(() => toKobo(Number.MAX_SAFE_INTEGER + 1)).toThrow(MoneyError);
    expect(() => toKobo("1.5")).toThrow(MoneyError);
  });
});

describe("formatNaira", () => {
  it("formats with thousands separators", () => {
    expect(formatNaira(150_050n)).toBe("₦1,500.50");
    expect(formatNaira(123_456_789_00n)).toBe("₦123,456,789.00");
    expect(formatNaira(5n)).toBe("₦0.05");
    expect(formatNaira(-150_000n)).toBe("-₦1,500.00");
    expect(formatNaira(150_000n, { alwaysShowKobo: false })).toBe("₦1,500");
    expect(formatNaira(150_000n, { symbol: false })).toBe("1,500.00");
  });
});

describe("applyBps", () => {
  it("computes basis points with half-up rounding", () => {
    expect(applyBps(10_000n, 150)).toBe(150n);
    expect(applyBps(333n, 5_000)).toBe(167n); // 166.5 → 167
    expect(applyBps(1n, 4_999)).toBe(0n);
    expect(applyBps(100_000n, 0)).toBe(0n);
  });
  it("rejects fractional bps", () => {
    expect(() => applyBps(100n, 1.5)).toThrow(MoneyError);
  });
});

describe("sumKobo", () => {
  it("sums exactly", () => {
    expect(sumKobo([1n, 2n, 3n])).toBe(6n);
    expect(sumKobo([])).toBe(0n);
  });
});
