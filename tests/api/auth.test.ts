import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DELETE as endSession, POST as createSession } from "@/app/api/v1/auth/session/route";
import {
  DELETE as cancelDeletion,
  POST as requestDeletion,
} from "@/app/api/v1/me/deletion-request/route";
import { POST as refreshVerification } from "@/app/api/v1/me/email-verification/route";
import { GET as getMe, PATCH as patchMe } from "@/app/api/v1/me/route";
import { overrideDeps, resetDeps } from "@/server/container";
import {
  adminAuditLogs,
  ledgerAccounts,
  notificationPreferences,
  referrals,
  rewardAccounts,
  userPreferences,
  users,
  wallets,
} from "@/server/db/schema";
import type { Database } from "@/server/db/types";
import { createTestDatabase, type TestDatabase } from "../db/test-database";
import { call, sessionCookieFrom } from "../support/api";
import { FakeIdentityProvider } from "../support/fake-identity";

let tdb: TestDatabase;
let db: Database;
let idp: FakeIdentityProvider;
let n = 0;
let ipCounter = 0;

/** Unique IP per test so the auth rate limiter doesn't interfere. */
const freshIp = () => `198.51.100.${(++ipCounter % 250) + 1}`;

function newFirebaseUser(extra: Partial<Parameters<FakeIdentityProvider["addUser"]>[0]> = {}) {
  n += 1;
  return idp.addUser({ uid: `fb-uid-${n}`, email: `Person${n}@Test.Invalid`, name: `Test Person ${n}`, ...extra });
}

async function signIn(uid: string, opts: { referralCode?: string; ip?: string } = {}) {
  const idToken = idp.issueIdToken(uid);
  const r = await call(createSession, "POST", "/api/v1/auth/session", {
    body: { idToken, ...(opts.referralCode ? { referralCode: opts.referralCode } : {}) },
    ip: opts.ip ?? freshIp(),
  });
  return { ...r, cookie: sessionCookieFrom(r.res), idToken };
}

async function dbUser(uid: string) {
  const [u] = await db.select().from(users).where(eq(users.firebaseUid, uid));
  return u;
}

beforeAll(async () => {
  tdb = await createTestDatabase();
  db = tdb.db as unknown as Database;
});

afterAll(async () => {
  resetDeps();
  await tdb.client.close();
});

beforeEach(() => {
  idp = new FakeIdentityProvider();
  overrideDeps({ db, identity: idp });
});

describe("POST /api/v1/auth/session — registration and sign-in", () => {
  it("provisions a CUSTOMER with wallet, ledger account and preferences atomically", async () => {
    const fb = newFirebaseUser();
    const { status, json, res, cookie } = await signIn(fb.uid);

    expect(status).toBe(201);
    expect(json.data?.created).toBe(true);
    expect(cookie).toBeDefined();
    const setCookie = res.headers.get("set-cookie")!;
    expect(setCookie).toMatch(/HttpOnly/);
    expect(setCookie).toMatch(/SameSite=Lax/);
    expect(setCookie).toMatch(/Path=\//);

    const user = (await dbUser(fb.uid))!;
    expect(user.role).toBe("CUSTOMER");
    expect(user.email).toBe(fb.email!.toLowerCase());

    const ws = await db.select().from(wallets).where(eq(wallets.userId, user.id));
    expect(ws).toHaveLength(1);
    const [acc] = await db.select().from(ledgerAccounts).where(eq(ledgerAccounts.id, ws[0]!.ledgerAccountId));
    expect(acc!.type).toBe("LIABILITY");
    expect(acc!.balanceKobo).toBe(0n);
    expect(acc!.allowNegative).toBe(false);

    expect(await db.select().from(userPreferences).where(eq(userPreferences.userId, user.id))).toHaveLength(1);
    expect(
      await db.select().from(notificationPreferences).where(eq(notificationPreferences.userId, user.id)),
    ).toHaveLength(5);
    expect(await db.select().from(rewardAccounts).where(eq(rewardAccounts.userId, user.id))).toHaveLength(1);

    // Response never exposes internal identifiers or secrets.
    const profile = json.data!.profile as Record<string, unknown>;
    expect(profile).not.toHaveProperty("firebaseUid");
    expect(profile).not.toHaveProperty("mfaSecretCiphertext");
    expect(JSON.stringify(json)).not.toContain(cookie!);
  });

  it("ignores role claims in the token — new users are always CUSTOMER", async () => {
    const fb = newFirebaseUser({ extraClaims: { role: "SUPER_ADMIN", admin: true } });
    const { status, json } = await signIn(fb.uid);
    expect(status).toBe(201);
    expect((json.data!.profile as { role: string }).role).toBe("CUSTOMER");
    expect((await dbUser(fb.uid))!.role).toBe("CUSTOMER");
  });

  it("rejects attempts to set a role in the request body", async () => {
    const fb = newFirebaseUser();
    const { status, json } = await call(createSession, "POST", "/api/v1/auth/session", {
      body: { idToken: idp.issueIdToken(fb.uid), role: "ADMIN" },
      ip: freshIp(),
    });
    expect(status).toBe(400);
    expect(json.error?.code).toBe("VALIDATION_FAILED");
    expect(await dbUser(fb.uid)).toBeUndefined();
  });

  it("is idempotent on repeat sign-in (same user, one wallet)", async () => {
    const fb = newFirebaseUser();
    await signIn(fb.uid);
    const second = await signIn(fb.uid);
    expect(second.status).toBe(200);
    expect(second.json.data?.created).toBe(false);
    const user = (await dbUser(fb.uid))!;
    expect(await db.select().from(wallets).where(eq(wallets.userId, user.id))).toHaveLength(1);
  });

  it("handles simultaneous first sign-ins without duplicating the account", async () => {
    const fb = newFirebaseUser();
    const results = await Promise.all([signIn(fb.uid), signIn(fb.uid), signIn(fb.uid)]);
    expect(results.every((r) => r.status === 200 || r.status === 201)).toBe(true);
    const [{ n: count }] = (await db
      .select({ n: sql<number>`count(*)::int` })
      .from(users)
      .where(eq(users.firebaseUid, fb.uid))) as [{ n: number }];
    expect(count).toBe(1);
    const user = (await dbUser(fb.uid))!;
    expect(await db.select().from(wallets).where(eq(wallets.userId, user.id))).toHaveLength(1);
  });

  it("requires a recent sign-in (stale ID tokens cannot mint sessions)", async () => {
    const fb = newFirebaseUser();
    const stale = idp.issueIdToken(fb.uid, { authTime: Math.floor(Date.now() / 1000) - 600 });
    const { status, json } = await call(createSession, "POST", "/api/v1/auth/session", {
      body: { idToken: stale },
      ip: freshIp(),
    });
    expect(status).toBe(401);
    expect(json.error?.code).toBe("REAUTH_REQUIRED");
    expect(await dbUser(fb.uid)).toBeUndefined();
  });

  it("rejects invalid tokens", async () => {
    const { status, json } = await call(createSession, "POST", "/api/v1/auth/session", {
      body: { idToken: "x".repeat(40) },
      ip: freshIp(),
    });
    expect(status).toBe(401);
    expect(json.error?.code).toBe("UNAUTHENTICATED");
  });

  it("rejects cross-site requests (login CSRF)", async () => {
    const fb = newFirebaseUser();
    for (const origin of ["https://evil.example", null]) {
      const { status } = await call(createSession, "POST", "/api/v1/auth/session", {
        body: { idToken: idp.issueIdToken(fb.uid) },
        origin,
        ip: freshIp(),
      });
      expect(status).toBe(403);
    }
    expect(await dbUser(fb.uid)).toBeUndefined();
  });

  it("returns 503 when the identity provider is down (and creates nothing)", async () => {
    const fb = newFirebaseUser();
    const idToken = idp.issueIdToken(fb.uid);
    idp.unavailable = true;
    const { status, json } = await call(createSession, "POST", "/api/v1/auth/session", {
      body: { idToken },
      ip: freshIp(),
    });
    expect(status).toBe(503);
    expect(json.error?.code).toBe("SERVICE_UNAVAILABLE");
    expect(await dbUser(fb.uid)).toBeUndefined();
  });

  it("rate-limits session creation per client IP", async () => {
    const fb = newFirebaseUser();
    const ip = "192.0.2.77";
    let last;
    for (let i = 0; i < 21; i++) last = await signIn(fb.uid, { ip });
    expect(last!.status).toBe(429);
    expect(last!.json.error?.code).toBe("RATE_LIMITED");
    expect(last!.res.headers.get("retry-after")).toMatch(/^\d+$/);
  });
});

describe("referrals", () => {
  it("links a new user to a valid referrer", async () => {
    const referrer = newFirebaseUser();
    const r1 = await signIn(referrer.uid);
    const code = (r1.json.data!.profile as { referralCode: string }).referralCode;

    const invitee = newFirebaseUser();
    const r2 = await signIn(invitee.uid, { referralCode: code.toLowerCase() });
    expect(r2.json.data?.referralApplied).toBe(true);

    const inviteeRow = (await dbUser(invitee.uid))!;
    const referrerRow = (await dbUser(referrer.uid))!;
    expect(inviteeRow.referredByUserId).toBe(referrerRow.id);
    const rows = await db.select().from(referrals).where(eq(referrals.referredUserId, inviteeRow.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe("PENDING");
  });

  it("still registers the user when the referral code is unknown", async () => {
    const fb = newFirebaseUser();
    const r = await signIn(fb.uid, { referralCode: "NOSUCHCODE" });
    expect(r.status).toBe(201);
    expect(r.json.data?.referralApplied).toBe(false);
  });

  it("does not apply a referral code on a later sign-in", async () => {
    const referrer = newFirebaseUser();
    const code = ((await signIn(referrer.uid)).json.data!.profile as { referralCode: string }).referralCode;
    const existing = newFirebaseUser();
    await signIn(existing.uid);
    const again = await signIn(existing.uid, { referralCode: code });
    expect(again.json.data?.referralApplied).toBe(false);
    expect((await dbUser(existing.uid))!.referredByUserId).toBeNull();
  });
});

describe("authenticated requests", () => {
  it("rejects unauthenticated requests", async () => {
    const { status, json } = await call(getMe, "GET", "/api/v1/me");
    expect(status).toBe(401);
    expect(json.error?.code).toBe("UNAUTHENTICATED");
  });

  it("rejects forged session cookies and malformed bearer headers", async () => {
    expect((await call(getMe, "GET", "/api/v1/me", { cookie: "fake-session-999-nobody" })).status).toBe(401);
    expect(
      (await call(getMe, "GET", "/api/v1/me", { headers: { authorization: "Token abc" } })).status,
    ).toBe(401);
  });

  it("accepts the session cookie and returns only the caller's profile", async () => {
    const a = newFirebaseUser();
    const b = newFirebaseUser();
    const sa = await signIn(a.uid);
    await signIn(b.uid);
    const { status, json } = await call(getMe, "GET", "/api/v1/me", { cookie: sa.cookie });
    expect(status).toBe(200);
    expect(json.data!.email).toBe(a.email!.toLowerCase());
  });

  it("accepts a Firebase ID token as a bearer credential", async () => {
    const fb = newFirebaseUser();
    await signIn(fb.uid);
    const { status, json } = await call(getMe, "GET", "/api/v1/me", { bearer: idp.issueIdToken(fb.uid) });
    expect(status).toBe(200);
    expect(json.data!.email).toBe(fb.email!.toLowerCase());
  });

  it("blocks suspended accounts", async () => {
    const fb = newFirebaseUser();
    const s = await signIn(fb.uid);
    await db.update(users).set({ status: "SUSPENDED" }).where(eq(users.firebaseUid, fb.uid));
    const { status, json } = await call(getMe, "GET", "/api/v1/me", { cookie: s.cookie });
    expect(status).toBe(403);
    expect(json.error?.code).toBe("ACCOUNT_SUSPENDED");
    // …and they cannot mint a new session either.
    expect((await signIn(fb.uid)).status).toBe(403);
  });
});

describe("PATCH /api/v1/me", () => {
  it("updates the caller's own name and preferences", async () => {
    const fb = newFirebaseUser();
    const s = await signIn(fb.uid);
    const { status, json } = await call(patchMe, "PATCH", "/api/v1/me", {
      cookie: s.cookie,
      body: { displayName: "Aisha Bello", preferences: { language: "ha", theme: "dark" } },
    });
    expect(status).toBe(200);
    expect(json.data!.displayName).toBe("Aisha Bello");
    expect(json.data!.preferences).toMatchObject({ language: "ha", theme: "dark" });
  });

  it.each([
    [{ role: "ADMIN" }],
    [{ status: "ACTIVE", displayName: "x" }],
    [{ userId: "00000000-0000-0000-0000-000000000000", displayName: "x" }],
    [{ email: "new@test.invalid" }],
    [{ preferences: { language: "fr" } }],
    [{ displayName: "<script>alert(1)</script>" }],
  ])("rejects disallowed or invalid fields: %j", async (body) => {
    const fb = newFirebaseUser();
    const s = await signIn(fb.uid);
    const { status } = await call(patchMe, "PATCH", "/api/v1/me", { cookie: s.cookie, body });
    expect(status).toBe(400);
    expect((await dbUser(fb.uid))!.role).toBe("CUSTOMER");
  });

  it("cannot modify another user's record", async () => {
    const a = newFirebaseUser();
    const b = newFirebaseUser();
    const sa = await signIn(a.uid);
    await signIn(b.uid);
    const bBefore = (await dbUser(b.uid))!;
    await call(patchMe, "PATCH", "/api/v1/me", { cookie: sa.cookie, body: { displayName: "Changed" } });
    const bAfter = (await dbUser(b.uid))!;
    expect(bAfter.displayName).toBe(bBefore.displayName);
    expect((await dbUser(a.uid))!.displayName).toBe("Changed");
  });

  it("requires same-origin for cookie-authenticated writes (CSRF)", async () => {
    const fb = newFirebaseUser();
    const s = await signIn(fb.uid);
    const { status } = await call(patchMe, "PATCH", "/api/v1/me", {
      cookie: s.cookie,
      origin: "https://evil.example",
      body: { displayName: "Hacked" },
    });
    expect(status).toBe(403);
    expect((await dbUser(fb.uid))!.displayName).not.toBe("Hacked");
  });

  it("allows bearer-authenticated writes without an Origin header", async () => {
    const fb = newFirebaseUser();
    await signIn(fb.uid);
    const { status } = await call(patchMe, "PATCH", "/api/v1/me", {
      bearer: idp.issueIdToken(fb.uid),
      origin: null,
      body: { displayName: "Api Client" },
    });
    expect(status).toBe(200);
  });
});

describe("sign-out", () => {
  it("revokes the session so the cookie stops working", async () => {
    const fb = newFirebaseUser();
    const s = await signIn(fb.uid);
    const out = await call(endSession, "DELETE", "/api/v1/auth/session", { cookie: s.cookie });
    expect(out.status).toBe(200);
    expect(out.res.headers.get("set-cookie")).toMatch(/Max-Age=0/);
    expect((await call(getMe, "GET", "/api/v1/me", { cookie: s.cookie })).status).toBe(401);
  });

  it("signs out every device and revokes Firebase refresh tokens", async () => {
    const fb = newFirebaseUser();
    const phone = await signIn(fb.uid);
    const laptop = await signIn(fb.uid);
    await call(endSession, "DELETE", "/api/v1/auth/session", { cookie: laptop.cookie, body: { allDevices: true } });
    expect((await call(getMe, "GET", "/api/v1/me", { cookie: phone.cookie })).status).toBe(401);
    expect(idp.revokedUids).toContain(fb.uid);
  });

  it("clears the cookie even when not signed in", async () => {
    const out = await call(endSession, "DELETE", "/api/v1/auth/session");
    expect(out.status).toBe(200);
    expect(out.res.headers.get("set-cookie")).toMatch(/Max-Age=0/);
  });
});

describe("email verification status", () => {
  it("refreshes from the identity provider, never from the client", async () => {
    const fb = newFirebaseUser();
    const s = await signIn(fb.uid);
    expect((await dbUser(fb.uid))!.emailVerified).toBe(false);

    const unchanged = await call(refreshVerification, "POST", "/api/v1/me/email-verification", {
      cookie: s.cookie,
    });
    expect(unchanged.json.data!.emailVerified).toBe(false);

    idp.setEmailVerified(fb.uid, true);
    const after = await call(refreshVerification, "POST", "/api/v1/me/email-verification", { cookie: s.cookie });
    expect(after.json.data!.emailVerified).toBe(true);
    expect((await dbUser(fb.uid))!.emailVerified).toBe(true);
  });
});

describe("account deletion requests", () => {
  it("flags the account, audits it, and can be withdrawn", async () => {
    const fb = newFirebaseUser();
    const s = await signIn(fb.uid);

    expect(
      (await call(requestDeletion, "POST", "/api/v1/me/deletion-request", { cookie: s.cookie, body: {} })).status,
    ).toBe(400); // explicit confirmation required

    const req = await call(requestDeletion, "POST", "/api/v1/me/deletion-request", {
      cookie: s.cookie,
      body: { confirm: true, reason: "No longer needed" },
    });
    expect(req.status).toBe(202);
    expect(req.json.data!.status).toBe("DELETION_REQUESTED");

    const dup = await call(requestDeletion, "POST", "/api/v1/me/deletion-request", {
      cookie: s.cookie,
      body: { confirm: true },
    });
    expect(dup.status).toBe(409);

    const user = (await dbUser(fb.uid))!;
    const logs = await db.select().from(adminAuditLogs).where(eq(adminAuditLogs.targetId, user.id));
    expect(logs.map((l) => l.action)).toContain("account.deletion_requested");

    const cancel = await call(cancelDeletion, "DELETE", "/api/v1/me/deletion-request", { cookie: s.cookie });
    expect(cancel.status).toBe(200);
    expect(cancel.json.data!.status).toBe("ACTIVE");
  });
});

describe("GET /api/v1/wallet", () => {
  it("returns only the signed-in user's wallet", async () => {
    const { GET: getWallet } = await import("@/app/api/v1/wallet/route");
    const alice = newFirebaseUser();
    const bob = newFirebaseUser();
    const a = await signIn(alice.uid);
    await signIn(bob.uid);

    expect((await call(getWallet, "GET", "/api/v1/wallet")).status).toBe(401);

    const res = await call(getWallet, "GET", "/api/v1/wallet", { cookie: a.cookie });
    expect(res.status).toBe(200);
    expect(res.json.data).toMatchObject({ wallet: { currency: "NGN", status: "ACTIVE", balanceKobo: "0" }, activity: [] });

    const [aliceWallet] = await db
      .select({ id: wallets.id })
      .from(wallets)
      .innerJoin(users, eq(users.id, wallets.userId))
      .where(eq(users.firebaseUid, alice.uid));
    expect(res.json.data.wallet.id).toBe(aliceWallet!.id);
  });
});
