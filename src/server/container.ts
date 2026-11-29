import "server-only";
import { firebaseIdentityProvider } from "@/server/auth/firebase-identity";
import type { IdentityProvider } from "@/server/auth/identity-provider";
import { getEnv } from "@/server/config/env";
import { getDb } from "@/server/db/client";
import type { Database } from "@/server/db/types";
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
  now: () => Date;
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
