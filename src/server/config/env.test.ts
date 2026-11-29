import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { EnvValidationError, parseServerEnv } from "./env";

const base = {
  APP_ENV: "development",
  APP_URL: "http://localhost:3000",
  DATABASE_URL: "postgresql://u:p@host/db",
};

describe("parseServerEnv", () => {
  it("accepts a minimal development configuration", () => {
    const env = parseServerEnv(base);
    expect(env.APP_ENV).toBe("development");
    expect(env.DATABASE_POOL_MAX).toBe(10);
    expect(env.PAYSTACK_SECRET_KEY).toBeUndefined();
  });

  it("treats empty strings as unset", () => {
    expect(parseServerEnv({ ...base, PAYSTACK_SECRET_KEY: "" }).PAYSTACK_SECRET_KEY).toBeUndefined();
    expect(parseServerEnv({ ...base, DATABASE_URL_UNPOOLED: "" }).DATABASE_URL_UNPOOLED).toBeUndefined();
    expect(() => parseServerEnv({ ...base, DATABASE_URL_UNPOOLED: "mysql://x" })).toThrow(EnvValidationError);
  });

  it("rejects a non-postgres DATABASE_URL", () => {
    expect(() => parseServerEnv({ ...base, DATABASE_URL: "mysql://x" })).toThrow(EnvValidationError);
  });

  it("rejects live Paystack keys outside production", () => {
    expect(() => parseServerEnv({ ...base, PAYSTACK_SECRET_KEY: "sk_live_abc" })).toThrow(/live keys/);
  });

  it("requires every integration credential in production", () => {
    try {
      parseServerEnv({ ...base, APP_ENV: "production", APP_URL: "https://fluxpay.example" });
      expect.unreachable();
    } catch (err) {
      const msg = (err as Error).message;
      for (const key of [
        "DATABASE_URL_UNPOOLED",
        "FIREBASE_PRIVATE_KEY",
        "PAYSTACK_SECRET_KEY",
        "VTU_PROVIDER_API_KEY",
        "FIELD_ENCRYPTION_KEY",
        "HASH_SECRET",
      ]) {
        expect(msg).toContain(key);
      }
    }
  });

  it("rejects a Firebase private key pasted with JSON punctuation, without echoing it", () => {
    // A freshly generated TEST key, in the one-line "\n"-escaped form used in .env files.
    const { privateKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
      publicKeyEncoding: { type: "spki", format: "pem" },
    });
    const escaped = privateKey.trim().replace(/\n/g, "\\n");
    expect(parseServerEnv({ ...base, FIREBASE_PRIVATE_KEY: escaped }).FIREBASE_PRIVATE_KEY).toBe(escaped);
    // As pasted from the JSON file, a stray quote, garbage, and a corrupted body.
    for (const bad of [`: "${escaped}\\n",`, `"${escaped}`, "not a key", escaped.replace("MII", "XXX")]) {
      try {
        parseServerEnv({ ...base, FIREBASE_PRIVATE_KEY: bad });
        expect.unreachable();
      } catch (err) {
        expect((err as Error).message).toMatch(/FIREBASE_PRIVATE_KEY: must be the service account's private_key/);
        expect((err as Error).message).not.toContain("MII");
      }
    }
  });

  it("keeps free AI tiers out of production and validates provider settings", () => {
    expect(parseServerEnv({ ...base, AI_PROVIDER: "anthropic", AI_PROVIDER_API_KEY: "k" }).AI_PROVIDER_TIER).toBe("free");
    expect(() => parseServerEnv({ ...base, AI_PROVIDER: "openai_compatible", AI_PROVIDER_API_KEY: "k" })).toThrow(/AI_PROVIDER_BASE_URL[\s\S]*AI_PROVIDER_MODEL/);
    expect(() => parseServerEnv({ ...base, AI_PROVIDER: "gpt" })).toThrow(EnvValidationError);
    const prod = { ...base, APP_ENV: "production", APP_URL: "https://x.example", AI_PROVIDER: "anthropic", AI_PROVIDER_API_KEY: "k" };
    try {
      parseServerEnv(prod);
    } catch (err) {
      expect((err as Error).message).toMatch(/AI_PROVIDER_TIER: production requires a paid AI tier/);
    }
  });

  it("keeps the supplier's live API out of non-production environments", () => {
    expect(parseServerEnv({ ...base, VTU_PROVIDER_BASE_URL: "https://api.sandbox.paybeta.ng" }).VTU_PROVIDER).toBe("paybeta");
    expect(() => parseServerEnv({ ...base, VTU_PROVIDER_BASE_URL: "https://api.paybeta.ng" })).toThrow(/only allowed when APP_ENV=production/);
    expect(() => parseServerEnv({ ...base, VTU_PROVIDER_BASE_URL: "http://api.sandbox.paybeta.ng" })).toThrow(/https/);
    expect(() =>
      parseServerEnv({ ...base, APP_ENV: "production", APP_URL: "https://fluxpay.example", VTU_PROVIDER_BASE_URL: "https://api.sandbox.paybeta.ng" }),
    ).toThrow(/production requires the live supplier API/);
  });

  it("rejects test Paystack keys and localhost in production", () => {
    expect(() =>
      parseServerEnv({ ...base, APP_ENV: "production", PAYSTACK_SECRET_KEY: "sk_test_abc" }),
    ).toThrow(/live key[\s\S]*https|https[\s\S]*live key/);
  });

  it("never echoes secret values in error messages", () => {
    try {
      parseServerEnv({ ...base, PAYSTACK_SECRET_KEY: "sk_live_SUPERSECRET" });
    } catch (err) {
      expect((err as Error).message).not.toContain("SUPERSECRET");
    }
  });

  it("validates the field encryption key length", () => {
    expect(() =>
      parseServerEnv({ ...base, FIELD_ENCRYPTION_KEY: Buffer.alloc(16).toString("base64") }),
    ).toThrow(/32 bytes/);
    expect(
      parseServerEnv({ ...base, FIELD_ENCRYPTION_KEY: Buffer.alloc(32).toString("base64") }).FIELD_ENCRYPTION_KEY,
    ).toBeDefined();
  });
});
