import { describe, expect, it } from "vitest";
import { normaliseAccountNumber, normaliseNigerianPhone } from "@/lib/validation/orders";
import { decryptField, encryptField } from "@/server/security/encryption";
import {
  fromPurchase,
  fromQuery,
  newOrderReference,
  newSupplierReference,
  nextCheckDelayMs,
  NOT_FOUND_GRACE_MS,
} from "./order-service";

const now = new Date("2026-11-29T23:30:00Z"); // 00:30 on the 30th in Lagos

describe("references", () => {
  it("are dated in Lagos time and supplier-safe", () => {
    expect(newOrderReference(now)).toMatch(/^FXP-20261130-[A-Z0-9]{6}$/);
    expect(newSupplierReference(now)).toMatch(/^FXPV20261130[A-Z0-9]{10}$/);
    expect(newSupplierReference(now)).not.toBe(newSupplierReference(now));
  });
});

describe("destinations", () => {
  it("normalise Nigerian phone numbers to E.164", () => {
    expect(normaliseNigerianPhone("0803 123 4567")).toBe("+2348031234567");
    expect(normaliseNigerianPhone("+234 (803) 123-4567")).toBe("+2348031234567");
    expect(normaliseNigerianPhone("07012345678")).toBe("+2347012345678");
    for (const bad of ["0603 123 4567", "+447700900123", "0803123456", "080312345678"]) expect(normaliseNigerianPhone(bad)).toBeNull();
  });

  it("accept only digits for smartcards and meters", () => {
    expect(normaliseAccountNumber("8072 916-698", "SMARTCARD")).toBe("8072916698");
    expect(normaliseAccountNumber("1234567", "SMARTCARD")).toBeNull();
    expect(normaliseAccountNumber("10428776010", "METER")).toBe("10428776010");
    expect(normaliseAccountNumber("ABC123456", "METER")).toBeNull();
  });
});

describe("purchase outcomes", () => {
  it("only a supplier success counts as delivered; a rejection is confirmed by query first", () => {
    const delivery = { providerTransactionId: "T", chargedKobo: 1n, token: null, units: null };
    expect(fromPurchase({ status: "SUCCESSFUL", ...delivery }).kind).toBe("DELIVERED");
    expect(fromPurchase({ status: "PENDING", providerTransactionId: null })).toMatchObject({ kind: "INCONCLUSIVE", status: "PENDING" });
    expect(fromPurchase({ status: "REJECTED", reason: "FAILED", message: "x" })).toMatchObject({ kind: "INCONCLUSIVE", status: "UNKNOWN" });
    expect(fromPurchase({ status: "UNKNOWN", reason: "network" })).toMatchObject({ kind: "INCONCLUSIVE", status: "UNKNOWN" });
  });

  it("'not found' becomes a failure only after the grace period", () => {
    const submitted = new Date(now.getTime() - NOT_FOUND_GRACE_MS + 1);
    expect(fromQuery({ status: "NOT_FOUND" }, submitted, now).kind).toBe("INCONCLUSIVE");
    expect(fromQuery({ status: "NOT_FOUND" }, new Date(now.getTime() - NOT_FOUND_GRACE_MS), now)).toMatchObject({ kind: "FAILED", code: "SUPPLIER_NOT_FOUND" });
    expect(fromQuery({ status: "NOT_FOUND" }, null, now).kind).toBe("INCONCLUSIVE");
    expect(fromQuery({ status: "FAILED", message: "x" }, null, now)).toMatchObject({ kind: "FAILED", code: "SUPPLIER_FAILED" });
    expect(fromQuery({ status: "UNKNOWN", reason: "http_500" }, null, now).kind).toBe("INCONCLUSIVE");
  });

  it("re-checks on a backoff schedule, then every 6 hours", () => {
    expect(nextCheckDelayMs(0)).toBe(2 * 60_000);
    expect(nextCheckDelayMs(3)).toBe(10 * 60_000);
    expect(nextCheckDelayMs(50)).toBe(6 * 3_600_000);
  });
});

describe("field encryption", () => {
  it("round-trips, uses a fresh IV, and is bound to its record", () => {
    const a = encryptField("1234-5678-9012-3456-7890", "order-1");
    const b = encryptField("1234-5678-9012-3456-7890", "order-1");
    expect(a).not.toBe(b);
    expect(a).not.toContain("1234");
    expect(decryptField(a, "order-1")).toBe("1234-5678-9012-3456-7890");
    expect(() => decryptField(a, "order-2")).toThrow();
  });

  it("detects tampering", () => {
    const [v, iv, tag, ct] = encryptField("secret-token", "o").split(":");
    const flipped = Buffer.from(ct!, "base64url");
    flipped[0] = flipped[0]! ^ 1;
    expect(() => decryptField([v, iv, tag, flipped.toString("base64url")].join(":"), "o")).toThrow();
    expect(() => decryptField("v0:x:y:z", "o")).toThrow(/Unsupported/);
  });
});
