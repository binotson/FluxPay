import "server-only";
import { firebaseIdentityProvider } from "@/server/auth/firebase-identity";
import type { IdentityProvider } from "@/server/auth/identity-provider";
import { getEnv } from "@/server/config/env";
import { getDb } from "@/server/db/client";
import type { Database } from "@/server/db/types";
import { AnthropicProvider } from "@/server/integrations/ai/anthropic";
import type { LlmProvider } from "@/server/integrations/ai/llm-provider";
import { OpenAiCompatibleProvider } from "@/server/integrations/ai/openai-compatible";
import { OpenAiCompatibleTranscriber, type SpeechTranscriber } from "@/server/integrations/ai/transcriber";
import type { PaymentProvider } from "@/server/integrations/payments/payment-provider";
import { PaystackProvider } from "@/server/integrations/payments/paystack";
import { PaybetaProvider } from "@/server/integrations/vtu/paybeta";
import type { VtuProvider } from "@/server/integrations/vtu/vtu-provider";

/**
 * Minimal dependency container. Production resolves real implementations
 * lazily; tests override them (PGlite database, fake identity provider, clock).
 */
export interface Deps {
  db: Database;
  identity: IdentityProvider;
  payments: PaymentProvider;
  vtu: VtuProvider;
  llm: LlmProvider;
  /** Voice input. Configured only for providers that accept audio (not Anthropic). */
  transcriber: SpeechTranscriber;
  now: () => Date;
}

let llm: LlmProvider | undefined;
function defaultLlm(): LlmProvider {
  if (!llm) {
    const env = getEnv();
    llm =
      env.AI_PROVIDER === "openai_compatible"
        ? new OpenAiCompatibleProvider({ apiKey: env.AI_PROVIDER_API_KEY, baseUrl: env.AI_PROVIDER_BASE_URL, model: env.AI_PROVIDER_MODEL })
        : new AnthropicProvider({
            apiKey: env.AI_PROVIDER === "anthropic" ? env.AI_PROVIDER_API_KEY : undefined,
            model: env.AI_PROVIDER_MODEL,
          });
  }
  return llm;
}

let transcriber: SpeechTranscriber | undefined;
function defaultTranscriber(): SpeechTranscriber {
  if (!transcriber) {
    const env = getEnv();
    const audio = env.AI_PROVIDER === "openai_compatible" && env.VOICE_INPUT !== "off";
    transcriber = new OpenAiCompatibleTranscriber({
      apiKey: audio ? env.AI_PROVIDER_API_KEY : undefined,
      baseUrl: env.AI_PROVIDER_BASE_URL,
      model: env.VOICE_TRANSCRIBE_MODEL ?? env.AI_PROVIDER_MODEL,
    });
  }
  return transcriber;
}

let vtu: VtuProvider | undefined;
function defaultVtu(): VtuProvider {
  if (!vtu) {
    const env = getEnv();
    vtu = new PaybetaProvider({
      apiKey: env.VTU_PROVIDER_API_KEY,
      baseUrl: env.VTU_PROVIDER_BASE_URL,
      webhookSecret: env.VTU_WEBHOOK_SECRET,
    });
  }
  return vtu;
}

let paystack: PaystackProvider | undefined;
function defaultPayments(): PaymentProvider {
  paystack ??= new PaystackProvider(getEnv().PAYSTACK_SECRET_KEY);
  return paystack;
}

let overrides: Partial<Deps> = {};

export function deps(): Deps {
  return {
    db: overrides.db ?? getDb(),
    identity: overrides.identity ?? firebaseIdentityProvider,
    get payments() {
      return overrides.payments ?? defaultPayments();
    },
    get vtu() {
      return overrides.vtu ?? defaultVtu();
    },
    get llm() {
      return overrides.llm ?? defaultLlm();
    },
    get transcriber() {
      return overrides.transcriber ?? defaultTranscriber();
    },
    now: overrides.now ?? (() => new Date()),
  };
}

/** Test-only. */
export function overrideDeps(next: Partial<Deps>): void {
  overrides = { ...overrides, ...next };
}

/** Test-only. */
export function resetDeps(): void {
  overrides = {};
}
