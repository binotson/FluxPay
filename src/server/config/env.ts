import { createPrivateKey } from "node:crypto";
import { z } from "zod";

/**
 * Server-side environment validation.
 *
 * - Values are validated lazily on first access (so `next build` doesn't
 *   require production secrets) and eagerly at server start via
 *   src/instrumentation.ts.
 * - In APP_ENV=production every integration credential is required and
 *   must be a LIVE credential; in other environments LIVE credentials are
 *   rejected, so test and live configurations cannot be mixed up.
 * - Never import this from client components.
 */

const appEnvs = ["development", "test", "staging", "production"] as const;
export type AppEnv = (typeof appEnvs)[number];

const optionalString = z
  .string()
  .trim()
  .transform((v) => (v === "" ? undefined : v))
  .optional();

const postgresUrl = z
  .string()
  .trim()
  .refine((v) => /^postgres(ql)?:\/\//.test(v), "must be a postgres:// connection string");

export const serverEnvSchema = z
  .object({
    APP_ENV: z.enum(appEnvs).default("development"),
    APP_URL: z.url({ protocol: /^https?$/ }),
    LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),

    DATABASE_URL: postgresUrl,
    // Empty means unset (as for every optional variable).
    DATABASE_URL_UNPOOLED: z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? undefined : v), postgresUrl.optional()),
    DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(50).default(10),

    // Phase 2 — Firebase Admin (service account)
    FIREBASE_PROJECT_ID: optionalString,
    FIREBASE_CLIENT_EMAIL: optionalString,
    FIREBASE_PRIVATE_KEY: optionalString,
    /** Local Auth emulator, e.g. 127.0.0.1:9099. Forbidden in production. */
    FIREBASE_AUTH_EMULATOR_HOST: optionalString,
    /** Session cookie lifetime (Firebase allows 5 minutes to 14 days). */
    SESSION_MAX_AGE_DAYS: z.coerce.number().int().min(1).max(14).default(5),

    // Phase 6 — Paystack (webhooks are verified with the secret key)
    PAYSTACK_SECRET_KEY: optionalString,
    PAYSTACK_PUBLIC_KEY: optionalString,

    // Phase 7 — VTU supplier
    /** Adapter to use. Only "paybeta" exists today. */
    VTU_PROVIDER: z.enum(["paybeta"]).default("paybeta"),
    VTU_PROVIDER_API_KEY: optionalString,
    /** https://api.sandbox.paybeta.ng (test) or https://api.paybeta.ng (live, production only). */
    VTU_PROVIDER_BASE_URL: optionalString,
    /** Webhook signing secret, if different from the API key (Paybeta docs: "API Secret Key"). */
    VTU_WEBHOOK_SECRET: optionalString,

    // Phase 9 — AI provider
    /** "anthropic" (Claude, official SDK) or "openai_compatible" (e.g. Gemini / Groq free tiers). */
    AI_PROVIDER: z.preprocess((v) => (v === "" ? undefined : v), z.enum(["anthropic", "openai_compatible"]).optional()),
    AI_PROVIDER_API_KEY: optionalString,
    /** Defaults: anthropic → claude-opus-5-5. Required for openai_compatible. */
    AI_PROVIDER_MODEL: optionalString,
    /** Required for openai_compatible, e.g. https://generativelanguage.googleapis.com/v1beta/openai */
    AI_PROVIDER_BASE_URL: optionalString,
    /**
     * "free" tiers may use prompts for training: development only, never real
     * customer data. Production requires "paid".
     */
    AI_PROVIDER_TIER: z.preprocess((v) => (v === "" ? undefined : v), z.enum(["free", "paid"]).default("free")),
    /** Assistant messages per user per 24 hours (cost control). */
    AI_DAILY_MESSAGE_LIMIT: z.coerce.number().int().min(1).max(10_000).default(100),
    /**
     * Voice input (Phase 10): transcription through the openai_compatible AI provider,
     * which must accept audio (verified: Gemini). "off" hides the microphone.
     */
    VOICE_INPUT: z.preprocess((v) => (v === "" ? undefined : v), z.enum(["on", "off"]).default("on")),
    /** Optional: a different model for transcription. Defaults to AI_PROVIDER_MODEL. */
    VOICE_TRANSCRIBE_MODEL: z.preprocess((v) => (v === "" ? undefined : v), z.string().min(1).max(100).optional()),

    // Secrets used by FluxPay itself
    /** 32-byte base64 key for encrypting electricity tokens / MFA secrets. */
    FIELD_ENCRYPTION_KEY: optionalString,
    /** Secret used to hash IP addresses and tokens before storage. */
    HASH_SECRET: optionalString,
  })
  .superRefine((env, ctx) => {
    const isProd = env.APP_ENV === "production";
    const require = (key: keyof typeof env, why: string) => {
      if (!env[key]) ctx.addIssue({ code: "custom", path: [key], message: `required: ${why}` });
    };

    if (env.FIELD_ENCRYPTION_KEY && Buffer.from(env.FIELD_ENCRYPTION_KEY, "base64").length !== 32) {
      ctx.addIssue({
        code: "custom",
        path: ["FIELD_ENCRYPTION_KEY"],
        message: "must be 32 bytes, base64-encoded",
      });
    }
    if (env.HASH_SECRET && env.HASH_SECRET.length < 32) {
      ctx.addIssue({ code: "custom", path: ["HASH_SECRET"], message: "must be at least 32 characters" });
    }

    const paystackKey = env.PAYSTACK_SECRET_KEY;
    if (paystackKey) {
      if (isProd && !paystackKey.startsWith("sk_live_")) {
        ctx.addIssue({ code: "custom", path: ["PAYSTACK_SECRET_KEY"], message: "production requires a live key" });
      }
      if (!isProd && paystackKey.startsWith("sk_live_")) {
        ctx.addIssue({
          code: "custom",
          path: ["PAYSTACK_SECRET_KEY"],
          message: "live keys are only allowed when APP_ENV=production",
        });
      }
    }

    if (env.VTU_PROVIDER_BASE_URL) {
      let host = "";
      try {
        const u = new URL(env.VTU_PROVIDER_BASE_URL);
        host = u.hostname;
        if (u.protocol !== "https:") ctx.addIssue({ code: "custom", path: ["VTU_PROVIDER_BASE_URL"], message: "must use https" });
      } catch {
        ctx.addIssue({ code: "custom", path: ["VTU_PROVIDER_BASE_URL"], message: "must be a URL" });
      }
      const live = host === "api.paybeta.ng";
      if (live && !isProd) {
        ctx.addIssue({
          code: "custom",
          path: ["VTU_PROVIDER_BASE_URL"],
          message: "the live supplier API is only allowed when APP_ENV=production",
        });
      }
      if (isProd && host !== "" && !live) {
        ctx.addIssue({ code: "custom", path: ["VTU_PROVIDER_BASE_URL"], message: "production requires the live supplier API" });
      }
    }

    if (env.FIREBASE_PRIVATE_KEY) {
      // Catches keys pasted with JSON punctuation (e.g. `: "-----BEGIN…",`), which
      // otherwise only surface later as every sign-in failing.
      const pem = env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, "\n").trim();
      let valid = pem.startsWith("-----BEGIN PRIVATE KEY-----") && pem.endsWith("-----END PRIVATE KEY-----");
      if (valid) {
        try {
          createPrivateKey(pem);
        } catch {
          valid = false;
        }
      }
      if (!valid) {
        ctx.addIssue({
          code: "custom",
          path: ["FIREBASE_PRIVATE_KEY"],
          message: "must be the service account's private_key value only: from -----BEGIN PRIVATE KEY----- to -----END PRIVATE KEY----- (keep the \\n escapes, no JSON quotes or commas)",
        });
      }
    }

    if (env.AI_PROVIDER === "openai_compatible" && env.AI_PROVIDER_API_KEY) {
      if (!env.AI_PROVIDER_BASE_URL) ctx.addIssue({ code: "custom", path: ["AI_PROVIDER_BASE_URL"], message: "required for openai_compatible" });
      if (!env.AI_PROVIDER_MODEL) ctx.addIssue({ code: "custom", path: ["AI_PROVIDER_MODEL"], message: "required for openai_compatible" });
    }
    if (env.AI_PROVIDER_BASE_URL && !env.AI_PROVIDER_BASE_URL.startsWith("https://")) {
      ctx.addIssue({ code: "custom", path: ["AI_PROVIDER_BASE_URL"], message: "must use https" });
    }
    if (isProd && env.AI_PROVIDER && env.AI_PROVIDER_TIER !== "paid") {
      ctx.addIssue({
        code: "custom",
        path: ["AI_PROVIDER_TIER"],
        message: "production requires a paid AI tier (free tiers must never receive customer data)",
      });
    }

    if (isProd) {
      if (!env.APP_URL.startsWith("https://")) {
        ctx.addIssue({ code: "custom", path: ["APP_URL"], message: "production must use https" });
      }
      if (/localhost|127\.0\.0\.1/.test(env.APP_URL)) {
        ctx.addIssue({ code: "custom", path: ["APP_URL"], message: "production must not use localhost" });
      }
      if (env.FIREBASE_AUTH_EMULATOR_HOST) {
        ctx.addIssue({
          code: "custom",
          path: ["FIREBASE_AUTH_EMULATOR_HOST"],
          message: "the Auth emulator must never be used in production",
        });
      }
      require("DATABASE_URL_UNPOOLED", "migrations");
      require("FIREBASE_PROJECT_ID", "authentication");
      require("FIREBASE_CLIENT_EMAIL", "authentication");
      require("FIREBASE_PRIVATE_KEY", "authentication");
      require("PAYSTACK_SECRET_KEY", "wallet funding");
      require("PAYSTACK_PUBLIC_KEY", "wallet funding");
      require("VTU_PROVIDER_API_KEY", "service fulfilment");
      require("VTU_PROVIDER_BASE_URL", "service fulfilment");
      require("FIELD_ENCRYPTION_KEY", "encrypting tokens");
      require("HASH_SECRET", "hashing identifiers");
    }
  });

export type ServerEnv = z.infer<typeof serverEnvSchema>;

export class EnvValidationError extends Error {
  constructor(public readonly issues: string[]) {
    super(`Invalid environment configuration:\n  - ${issues.join("\n  - ")}`);
    this.name = "EnvValidationError";
  }
}

/** Parse an env object. Error messages contain variable names only — never values. */
export function parseServerEnv(source: Record<string, string | undefined>): ServerEnv {
  const result = serverEnvSchema.safeParse(source);
  if (!result.success) {
    throw new EnvValidationError(
      result.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`),
    );
  }
  return result.data;
}

let cached: ServerEnv | undefined;

export function getEnv(): ServerEnv {
  cached ??= parseServerEnv(process.env);
  return cached;
}

/** Test-only: reset the memoised env. */
export function resetEnvCacheForTests() {
  cached = undefined;
}
