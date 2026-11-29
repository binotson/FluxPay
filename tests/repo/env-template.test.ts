/**
 * Guard against committing credentials: `.env.example` is tracked by git and
 * must only ever contain placeholders. Real values belong in `.env.local`.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const SECRET_KEYS = [
  "DATABASE_URL",
  "DATABASE_URL_UNPOOLED",
  "TEST_DATABASE_URL",
  "FIREBASE_PRIVATE_KEY",
  "FIREBASE_CLIENT_EMAIL",
  "PAYSTACK_SECRET_KEY",
  "PAYSTACK_PUBLIC_KEY",
  "VTU_PROVIDER_API_KEY",
  "VTU_WEBHOOK_SECRET",
  "AI_PROVIDER_API_KEY",
  "FIELD_ENCRYPTION_KEY",
  "HASH_SECRET",
];

const template = readFileSync(".env.example", "utf8");
const values = new Map(
  template
    .split(/\r?\n/)
    .filter((l) => /^[A-Z0-9_]+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).trim()] as const),
);

describe(".env.example", () => {
  it.each(SECRET_KEYS)("leaves %s empty", (key) => {
    expect(values.has(key), `${key} should be listed`).toBe(true);
    expect(values.get(key), `${key} must be empty in .env.example; put real values in .env.local`).toBe("");
  });

  it("contains no credential-looking values anywhere", () => {
    expect(template).not.toMatch(/sk_(test|live)_[A-Za-z0-9]{8,}/);
    expect(template).not.toMatch(/pk_(test|live)_[A-Za-z0-9]{8,}/);
    expect(template).not.toMatch(/postgres(ql)?:\/\/[^\s:@]+:[^\s@]+@/);
    expect(template).not.toMatch(/-----BEGIN [A-Z ]*PRIVATE KEY-----/);
  });
});
