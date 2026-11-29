import { generateKeyPairSync } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { resetEnvCacheForTests } from "@/server/config/env";
import { readCookie, serializeClearedSessionCookie, serializeSessionCookie, sessionCookieName } from "./cookies";

const saved = { ...process.env };
afterEach(() => {
  process.env = { ...saved };
  resetEnvCacheForTests();
});

describe("session cookies", () => {
  it("are HttpOnly, SameSite=Lax, Path=/ and not Secure on plain-http dev", () => {
    const c = serializeSessionCookie("abc", 100);
    expect(c).toBe("fluxpay_session=abc; Path=/; Max-Age=100; HttpOnly; SameSite=Lax");
  });

  it("use the __Host- prefix and Secure in production", () => {
    Object.assign(process.env, {
      APP_ENV: "production",
      APP_URL: "https://fluxpay.example",
      // Minimal production config so env validation passes.
      DATABASE_URL_UNPOOLED: "postgresql://u:p@h/db",
      FIREBASE_PROJECT_ID: "p",
      FIREBASE_CLIENT_EMAIL: "e@p.iam.gserviceaccount.com",
      // A freshly generated TEST key (startup validates the key format).
      FIREBASE_PRIVATE_KEY: generateKeyPairSync("rsa", {
        modulusLength: 2048,
        privateKeyEncoding: { type: "pkcs8", format: "pem" },
        publicKeyEncoding: { type: "spki", format: "pem" },
      }).privateKey,
      PAYSTACK_SECRET_KEY: "sk_live_x",
      PAYSTACK_PUBLIC_KEY: "pk_live_x",
      VTU_PROVIDER_API_KEY: "k",
      VTU_PROVIDER_BASE_URL: "https://api.paybeta.ng",
      FIELD_ENCRYPTION_KEY: Buffer.alloc(32).toString("base64"),
    });
    resetEnvCacheForTests();
    expect(sessionCookieName()).toBe("__Host-fluxpay_session");
    expect(serializeSessionCookie("abc")).toMatch(/^__Host-fluxpay_session=abc; Path=\/; .*HttpOnly; SameSite=Lax; Secure$/);
  });

  it("clear with Max-Age=0", () => {
    expect(serializeClearedSessionCookie()).toMatch(/fluxpay_session=; Path=\/; Max-Age=0/);
  });

  it("parses cookie headers", () => {
    expect(readCookie("a=1; fluxpay_session=xyz; b=2", "fluxpay_session")).toBe("xyz");
    expect(readCookie("fluxpay_session=", "fluxpay_session")).toBeUndefined();
    expect(readCookie(null, "fluxpay_session")).toBeUndefined();
    expect(readCookie("xfluxpay_session=1", "fluxpay_session")).toBeUndefined();
  });
});
