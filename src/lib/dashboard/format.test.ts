import { describe, expect, it } from "vitest";
import { isActivePath } from "@/components/app-shell/nav";
import { firstName, formatDateTime, formatPoints, initials, naira, ORDER_STATUS } from "./format";

describe("display helpers", () => {
  it("formats kobo strings as naira without floats", () => {
    expect(naira("0")).toBe("₦0.00");
    expect(naira("123456789012345")).toBe("₦1,234,567,890,123.45");
  });

  it("groups reward points", () => {
    expect(formatPoints("0")).toBe("0");
    expect(formatPoints("1234567")).toBe("1,234,567");
  });

  it("renders dates in Lagos time regardless of the server time zone", () => {
    // 23:30 UTC is 00:30 the next day in Lagos (UTC+1).
    expect(formatDateTime("2026-11-29T23:30:00Z")).toMatch(/30 Nov 2026/);
  });

  it("derives greetings and initials without inventing names", () => {
    expect(firstName("  Amina   Bello ")).toBe("Amina");
    expect(firstName(null)).toBeNull();
    expect(firstName("   ")).toBeNull();
    expect(initials("Amina Bello", null)).toBe("AB");
    expect(initials(null, "musa.ibrahim@example.invalid")).toBe("MI");
    expect(initials(null, null)).toBe("?");
  });

  it("never shows internal order states to customers", () => {
    expect(ORDER_STATUS.RECONCILIATION_REQUIRED.label).toBe("Processing");
    for (const { label } of Object.values(ORDER_STATUS)) expect(label).not.toMatch(/reconcil/i);
  });
});

describe("navigation", () => {
  it("marks the current section active", () => {
    expect(isActivePath("/wallet", "/wallet")).toBe(true);
    expect(isActivePath("/wallet/history", "/wallet")).toBe(true);
    expect(isActivePath("/wallets", "/wallet")).toBe(false);
    expect(isActivePath("/overview", "/wallet")).toBe(false);
  });
});
