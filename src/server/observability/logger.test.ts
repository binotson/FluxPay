import { describe, expect, it } from "vitest";
import { redact } from "./logger";

describe("redact", () => {
  it("removes secrets at any depth", () => {
    const out = redact({
      user: "u1",
      password: "hunter2",
      headers: { Authorization: "Bearer abc", "x-paystack-signature": "sig" },
      nested: [{ apiKey: "k", ok: 1 }],
      FIREBASE_PRIVATE_KEY: "-----BEGIN",
    }) as Record<string, unknown>;
    const json = JSON.stringify(out);
    for (const secret of ["hunter2", "Bearer abc", '"sig"', '"k"', "BEGIN"]) {
      expect(json).not.toContain(secret);
    }
    expect(out.user).toBe("u1");
  });

  it("serialises bigint", () => {
    expect(redact({ amount: 150n })).toEqual({ amount: "150" });
  });
});
