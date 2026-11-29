import "server-only";
import { firebaseIdentityProvider } from "@/server/auth/firebase-identity";
import type { IdentityProvider } from "@/server/auth/identity-provider";
import { getDb } from "@/server/db/client";
import type { Database } from "@/server/db/types";

/**
 * Minimal dependency container. Production resolves real implementations
 * lazily; tests override them (PGlite database, fake identity provider, clock).
 */
export interface Deps {
  db: Database;
  identity: IdentityProvider;
  now: () => Date;
}

let overrides: Partial<Deps> = {};

export function deps(): Deps {
  return {
    db: overrides.db ?? getDb(),
    identity: overrides.identity ?? firebaseIdentityProvider,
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
