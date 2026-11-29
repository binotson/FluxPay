/**
 * In-memory identity provider for automated tests. SIMULATED — it does not
 * talk to Firebase. Real Firebase behaviour is covered by tests/emulator.
 */
import {
  IdentityError,
  type IdentityProvider,
  type ProviderUserRecord,
  type VerifiedIdentity,
} from "@/server/auth/identity-provider";

interface FakeUser {
  uid: string;
  email?: string;
  emailVerified: boolean;
  name?: string;
  disabled: boolean;
  /** Extra claims a malicious/misconfigured token might carry (must be ignored). */
  extraClaims?: Record<string, unknown>;
}

export class FakeIdentityProvider implements IdentityProvider {
  private users = new Map<string, FakeUser>();
  private idTokens = new Map<string, VerifiedIdentity & { extraClaims?: Record<string, unknown> }>();
  private sessions = new Map<string, VerifiedIdentity>();
  private counter = 0;
  unavailable = false;
  revokedUids: string[] = [];

  addUser(user: Partial<FakeUser> & { uid: string }): FakeUser {
    const u: FakeUser = { emailVerified: false, disabled: false, ...user };
    this.users.set(u.uid, u);
    return u;
  }

  setEmailVerified(uid: string, verified: boolean) {
    const u = this.users.get(uid);
    if (u) u.emailVerified = verified;
  }

  /** Issue an ID token. `authTime` defaults to "now" (a fresh sign-in). */
  issueIdToken(uid: string, opts: { authTime?: number; signInProvider?: string } = {}): string {
    const u = this.users.get(uid);
    if (!u) throw new Error(`fake user ${uid} not registered`);
    const token = `fake-id-token-${++this.counter}-${uid}`;
    this.idTokens.set(token, {
      uid,
      email: u.email,
      emailVerified: u.emailVerified,
      name: u.name,
      signInProvider: opts.signInProvider ?? "password",
      authTime: opts.authTime ?? Math.floor(Date.now() / 1000),
      extraClaims: u.extraClaims,
    });
    return token;
  }

  private guard() {
    if (this.unavailable) throw new IdentityError("UNAVAILABLE", "simulated outage");
  }

  async verifyIdToken(idToken: string): Promise<VerifiedIdentity> {
    this.guard();
    const id = this.idTokens.get(idToken);
    if (!id) throw new IdentityError("INVALID", "invalid token");
    if (this.users.get(id.uid)?.disabled) throw new IdentityError("DISABLED", "disabled");
    // Deliberately pass extra claims through as an untyped object, the way a
    // decoded JWT would arrive, to prove the app never reads them.
    return { ...id, ...(id.extraClaims ?? {}) } as VerifiedIdentity;
  }

  async createSessionCookie(idToken: string): Promise<string> {
    this.guard();
    const id = await this.verifyIdToken(idToken);
    const cookie = `fake-session-${++this.counter}-${id.uid}`;
    this.sessions.set(cookie, id);
    return cookie;
  }

  async verifySessionCookie(cookie: string): Promise<VerifiedIdentity> {
    this.guard();
    const id = this.sessions.get(cookie);
    if (!id) throw new IdentityError("INVALID", "invalid session");
    return id;
  }

  async getUser(uid: string): Promise<ProviderUserRecord> {
    this.guard();
    const u = this.users.get(uid);
    if (!u) throw new IdentityError("INVALID", "no such user");
    return { uid, email: u.email, emailVerified: u.emailVerified, disabled: u.disabled, displayName: u.name };
  }

  async revokeRefreshTokens(uid: string): Promise<void> {
    this.guard();
    this.revokedUids.push(uid);
  }
}
