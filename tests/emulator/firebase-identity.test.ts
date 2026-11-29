/**
 * Real Firebase Admin SDK against the local Firebase Auth emulator.
 * Run with:  npm run test:emulator   (starts the emulator automatically)
 * Skipped when the emulator is not running.
 */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as createSession } from "@/app/api/v1/auth/session/route";
import { GET as getMe } from "@/app/api/v1/me/route";
import { firebaseIdentityProvider as idp } from "@/server/auth/firebase-identity";
import { IdentityError } from "@/server/auth/identity-provider";
import { overrideDeps, resetDeps } from "@/server/container";
import { users, wallets } from "@/server/db/schema";
import type { Database } from "@/server/db/types";
import { createTestDatabase, type TestDatabase } from "../db/test-database";
import { call, sessionCookieFrom } from "../support/api";

const host = process.env.FIREBASE_AUTH_EMULATOR_HOST;
const run = host ? describe : describe.skip;

async function emulatorSignUp(email: string, password: string) {
  const res = await fetch(
    `http://${host}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=emulator-api-key`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    },
  );
  if (!res.ok) throw new Error(`emulator signUp failed: ${res.status}`);
  return (await res.json()) as { idToken: string; localId: string };
}

async function emulatorSignIn(email: string, password: string) {
  const res = await fetch(
    `http://${host}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=emulator-api-key`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    },
  );
  return (await res.json()) as { idToken: string };
}

const unique = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

run("Firebase Admin against the Auth emulator", () => {
  let tdb: TestDatabase;
  let db: Database;

  beforeAll(async () => {
    process.env.FIREBASE_PROJECT_ID ??= "demo-fluxpay";
    tdb = await createTestDatabase();
    db = tdb.db as unknown as Database;
    overrideDeps({ db, identity: idp });
  });
  afterAll(async () => {
    resetDeps();
    await tdb.client.close();
  });

  // NOTE: the emulator issues unsigned tokens and firebase-admin skips signature
  // checks in emulator mode, so JWT signature verification can only be proven
  // against a real Firebase project (see TESTING.md → "staging checks").
  it("verifies a genuine ID token and rejects malformed ones", async () => {
    const email = `emu-${unique()}@test.invalid`;
    const { idToken, localId } = await emulatorSignUp(email, "Passw0rd!x");
    const id = await idp.verifyIdToken(idToken);
    expect(id.uid).toBe(localId);
    expect(id.email).toBe(email);
    expect(id.signInProvider).toBe("password");

    for (const bad of ["not-a-jwt", "a.b.c", ""]) {
      const err = await idp.verifyIdToken(bad).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(IdentityError);
      expect((err as IdentityError).reason).toBe("INVALID");
    }
  });

  it("creates and verifies session cookies, and honours revocation", async () => {
    const email = `emu-${unique()}@test.invalid`;
    const { idToken, localId } = await emulatorSignUp(email, "Passw0rd!x");
    const cookie = await idp.createSessionCookie(idToken, 60 * 60 * 1000);
    expect((await idp.verifySessionCookie(cookie)).uid).toBe(localId);

    // Revocation is second-granular; make sure the revoke time is after auth_time.
    await new Promise((r) => setTimeout(r, 1100));
    await idp.revokeRefreshTokens(localId);
    const err = await idp.verifySessionCookie(cookie, { checkRevoked: true }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(IdentityError);
    expect((err as IdentityError).reason).toBe("REVOKED");
  });

  it("reads verification status from the provider", async () => {
    const { localId } = await emulatorSignUp(`emu-${unique()}@test.invalid`, "Passw0rd!x");
    const rec = await idp.getUser(localId);
    expect(rec.emailVerified).toBe(false);
    expect(rec.disabled).toBe(false);
  });

  it("runs the full sign-in flow: real token → session cookie → FluxPay account → /me", async () => {
    const email = `emu-${unique()}@test.invalid`;
    await emulatorSignUp(email, "Passw0rd!x");
    const { idToken } = await emulatorSignIn(email, "Passw0rd!x");

    const session = await call(createSession, "POST", "/api/v1/auth/session", { body: { idToken } });
    expect(session.status).toBe(201);
    const cookie = sessionCookieFrom(session.res);
    expect(cookie).toBeDefined();

    const me = await call(getMe, "GET", "/api/v1/me", { cookie });
    expect(me.status).toBe(200);
    expect(me.json.data!.email).toBe(email);
    expect(me.json.data!.role).toBe("CUSTOMER");

    const [u] = await db.select().from(users).where(eq(users.email, email));
    expect(await db.select().from(wallets).where(eq(wallets.userId, u!.id))).toHaveLength(1);
  });
});
