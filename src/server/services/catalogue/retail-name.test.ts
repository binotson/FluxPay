import { describe, expect, it } from "vitest";
import { retailName } from "./retail-name";

describe("retailName", () => {
  it.each([
    ["1GB Weekly Plan (7 Days) - 800 Naira", "1GB Weekly Plan (7 Days)"],
    ["25GB Monthly Plan + Youtube & Social Plan (30 Days) - 8,000 Naira", "25GB Monthly Plan + Youtube & Social Plan (30 Days)"],
    ["250MB Night Plan (12 - 5 AM) - 50 Naira  - 1Day", "250MB Night Plan (12 - 5 AM) - 1Day"],
    ["MTN 30GB Monthly Broadband Plan_30days", "MTN 30GB Monthly Broadband Plan 30days"],
    ["GOtv Supa ₦6,500", "GOtv Supa"],
    ["DStv Starter", "DStv Starter"],
    ["Enugu Electricity electricity", "Enugu Electricity"],
    ["Ikeja Electric electricity", "Ikeja Electric electricity"],
    ["500MB + 25MB Night valid for 2Days", "500MB + 25MB Night valid for 2Days"],
  ])("%s → %s", (input, expected) => {
    expect(retailName(input)).toBe(expected);
  });
});

describe("retailName with the supplier price", () => {
  it.each([
    ["MTN 2.5GB Daily Plan/750 Daily", 75_000n, "MTN 2.5GB Daily Plan Daily"],
    ["MTN 20GB Weekly Plan-5000", 500_000n, "MTN 20GB Weekly Plan"],
    ["MTN ValueData 10,000", 1_000_000n, "MTN ValueData"],
    // Quantities equal to the price are kept.
    ["Airtel 750MB Weekly", 75_000n, "Airtel 750MB Weekly"],
    ["Glo 1000 mins bundle", 100_000n, "Glo 1000 mins bundle"],
    // A different number is not the price.
    ["MTN 1.5GB 2-Day Plan", 60_000n, "MTN 1.5GB 2-Day Plan"],
  ])("%s (cost %s kobo) → %s", (input, cost, expected) => {
    expect(retailName(input, cost)).toBe(expected);
  });
});
