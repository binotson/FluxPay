/**
 * Identity provider abstraction. Production uses Firebase Authentication
 * (see firebase-identity.ts); tests inject a fake.
 *
 * Everything returned here comes from a *verified* token or the provider's
 * admin API — never from the browser.
 */

export interface VerifiedIdentity {
  uid: string;
  email?: string;
  emailVerified: boolean;
  name?: string;
  picture?: string;
  phoneNumber?: string;
  /** e.g. "password", "google.com" */
  signInProvider?: string;
  /** Seconds since epoch when the user last actually signed in. */
  authTime: number;
}

export interface ProviderUserRecord {
  uid: string;
  email?: string;
  emailVerified: boolean;
  disabled: boolean;
  displayName?: string;
  phoneNumber?: string;
}

export type IdentityErrorReason =
  | "INVALID"
  | "EXPIRED"
  | "REVOKED"
  | "DISABLED"
  | "NOT_CONFIGURED"
  | "UNAVAILABLE";

export class IdentityError extends Error {
  constructor(
    public readonly reason: IdentityErrorReason,
    message: string,
  ) {
    super(message);
    this.name = "IdentityError";
  }
}

export interface IdentityProvider {
  verifyIdToken(idToken: string, opts?: { checkRevoked?: boolean }): Promise<VerifiedIdentity>;
  createSessionCookie(idToken: string, expiresInMs: number): Promise<string>;
  verifySessionCookie(cookie: string, opts?: { checkRevoked?: boolean }): Promise<VerifiedIdentity>;
  getUser(uid: string): Promise<ProviderUserRecord>;
  /** Invalidates all refresh tokens / sessions for the user ("sign out everywhere"). */
  revokeRefreshTokens(uid: string): Promise<void>;
}
