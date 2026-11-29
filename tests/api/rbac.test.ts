import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { POST as createSession } from "@/app/api/v1/auth/session/route";
import {
  hasPermission,
  PERMISSIONS,
  ROLE_PERMISSIONS,
  USER_ROLES,
  type Permission,
  type UserRole,
} from "@/server/auth/rbac";
import { overrideDeps, resetDeps } from "@/server/container";
import { users } from "@/server/db/schema";
import type { Database } from "@/server/db/types";
import { authedRoute } from "@/server/http/handler";
import { ok } from "@/server/http/response";
import { createTestDatabase, type TestDatabase } from "../db/test-database";
import { call, sessionCookieFrom } from "../support/api";
import { FakeIdentityProvider } from "../support/fake-identity";

describe("role → permission matrix", () => {
  it("gives customers no staff permissions", () => {
    expect(ROLE_PERMISSIONS.CUSTOMER.size).toBe(0);
  });

  it("keeps support staff away from financial and configuration powers", () => {
    for (const p of ["refunds.approve", "pricing.manage", "roles.manage", "settings.manage", "ledger.adjust"]) {
      expect(hasPermission("SUPPORT", p as Permission)).toBe(false);
    }
    expect(hasPermission("SUPPORT", "tickets.respond")).toBe(true);
  });

  it("reserves role and platform management for SUPER_ADMIN", () => {
    expect(hasPermission("ADMIN", "roles.manage")).toBe(false);
    expect(hasPermission("ADMIN", "settings.manage")).toBe(false);
    expect(hasPermission("SUPER_ADMIN", "roles.manage")).toBe(true);
  });

  it("resellers only reach the reseller portal", () => {
    expect([...ROLE_PERMISSIONS.RESELLER]).toEqual(["reseller.portal"]);
  });

  it("only references defined permissions", () => {
    for (const role of USER_ROLES) {
      for (const p of ROLE_PERMISSIONS[role]) expect(PERMISSIONS).toHaveProperty(p);
    }
  });
});

describe("authedRoute enforcement", () => {
  let tdb: TestDatabase;
  let db: Database;
  let idp: FakeIdentityProvider;
  let n = 0;

  const supportOnly = authedRoute({ permission: "customers.read" }, async () => ok({ secret: "staff data" }));
  const sensitive = authedRoute({ permission: "refunds.approve" }, async () => ok({ approved: true }));
  const verifiedOnly = authedRoute({ requireVerifiedEmail: true }, async () => ok({ fine: true }));

  async function sessionFor(role: UserRole, opts: { mfa?: boolean; verified?: boolean } = {}) {
    n += 1;
    const uid = `rbac-${n}`;
    idp.addUser({ uid, email: `rbac${n}@test.invalid`, emailVerified: opts.verified ?? false });
    const r = await call(createSession, "POST", "/api/v1/auth/session", {
      body: { idToken: idp.issueIdToken(uid) },
      ip: `192.0.2.${n}`,
    });
    // Promotion happens out-of-band (admin tooling) — simulated directly in the DB.
    await db.update(users).set({ role, mfaEnabled: opts.mfa ?? false }).where(eq(users.firebaseUid, uid));
    return sessionCookieFrom(r.res)!;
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

  it("denies customers and resellers access to staff endpoints", async () => {
    for (const role of ["CUSTOMER", "RESELLER"] as const) {
      const { status, json } = await call(supportOnly, "GET", "/x", { cookie: await sessionFor(role) });
      expect(status).toBe(403);
      expect(json.error?.code).toBe("FORBIDDEN");
      expect(JSON.stringify(json)).not.toContain("staff data");
    }
  });

  it("allows staff with the permission", async () => {
    for (const role of ["SUPPORT", "ADMIN", "SUPER_ADMIN"] as const) {
      expect((await call(supportOnly, "GET", "/x", { cookie: await sessionFor(role) })).status).toBe(200);
    }
  });

  it("re-reads the role from the database on every request (demotion takes effect immediately)", async () => {
    const cookie = await sessionFor("ADMIN");
    expect((await call(supportOnly, "GET", "/x", { cookie })).status).toBe(200);
    await db.update(users).set({ role: "CUSTOMER" }).where(eq(users.email, `rbac${n}@test.invalid`));
    expect((await call(supportOnly, "GET", "/x", { cookie })).status).toBe(403);
  });

  it("requires MFA for sensitive permissions", async () => {
    expect((await call(sensitive, "POST", "/x", { cookie: await sessionFor("ADMIN") })).status).toBe(403);
    expect((await call(sensitive, "POST", "/x", { cookie: await sessionFor("ADMIN", { mfa: true }) })).status).toBe(
      200,
    );
    expect(
      (await call(sensitive, "POST", "/x", { cookie: await sessionFor("SUPPORT", { mfa: true }) })).status,
    ).toBe(403);
  });

  it("requires a verified email when the route demands it", async () => {
    const unverified = await call(verifiedOnly, "POST", "/x", { cookie: await sessionFor("CUSTOMER") });
    expect(unverified.status).toBe(403);
    expect(unverified.json.error?.code).toBe("EMAIL_NOT_VERIFIED");
    const verified = await call(verifiedOnly, "POST", "/x", {
      cookie: await sessionFor("CUSTOMER", { verified: true }),
    });
    expect(verified.status).toBe(200);
  });
});
