import "server-only";
import { firebaseIdentityProvider } from "@/server/auth/firebase-identity";
import type { IdentityProvider } from "@/server/auth/identity-provider";
import { getEnv } from "@/server/config/env";
import { getDb } from "@/server/db/client";
import type { Database } from "@/server/db/types";
import type { PaymentProvider } from "@/server/integrations/payments/payment-provider";
import { PaystackProvider } from "@/server/integrations/payments/paystack";

/**
 * Minimal dependency container. Production resolves real implementations
 * lazily; tests override them (PGlite database, fake identity provider, clock).
 */
export interface Deps {
  db: Database;
  identity: IdentityProvider;
  payments: PaymentProvider;
  now: () => Date;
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
