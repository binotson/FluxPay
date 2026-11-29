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

describe("error serialization", () => {
  it("keeps Postgres diagnostics and the cause chain but never query params", async () => {
    const { redact } = await import("./logger");
    const pgErr = Object.assign(new Error("duplicate key value violates unique constraint"), { code: "23505", constraint: "users_email_lower_uq", routine: "_bt_check_unique" });
    const wrapped = new Error('Failed query: insert into "users" ("email") values ($1)\nparams: ada@example.com,+2348031234567', { cause: pgErr });
    const out = redact(wrapped) as Record<string, unknown>;
    const text = JSON.stringify(out);
    expect(out.message).toBe('Failed query: insert into "users" ("email") values ($1) [params redacted]');
    expect(out.cause).toMatchObject({ code: "23505", constraint: "users_email_lower_uq", routine: "_bt_check_unique" });
    expect(text).not.toContain("ada@example.com");
    expect(text).not.toContain("2348031234567");
  });
});
