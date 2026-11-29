/**
 * Dashboard read models against real Postgres (PGlite) with production
 * migrations: values come from the ledger, and users only see their own data.
 * Rows created here are TEST FIXTURES.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database } from "@/server/db/types";
import { getDashboardSummary, getWalletOverview } from "@/server/services/dashboard/dashboard-service";
import { findOrCreateUser } from "@/server/services/users/user-service";
import { createTestDatabase, type TestDatabase } from "./test-database";

let tdb: TestDatabase;
let db: Database;
let userA: string;
let userB: string;
let clearingAccount: string;

const now = new Date("2026-11-29T10:00:00Z");

async function provision(uid: string) {
  const { user } = await findOrCreateUser(
    db,
    { uid, email: `${uid}@test.invalid`, emailVerified: true, name: "Test User", authTime: 0 },
    { now },
  );
  return user.id;
}

async function walletAccountId(userId: string) {
  const res = await tdb.client.query<{ ledger_account_id: string }>(
    `SELECT ledger_account_id FROM wallets WHERE user_id = $1`,
    [userId],
  );
  return res.rows[0]!.ledger_account_id;
}

/** Balanced posting: DEBIT clearing (asset), CREDIT the customer wallet (liability). */
async function credit(userId: string, ref: string, amount: bigint) {
  const wallet = await walletAccountId(userId);
  await tdb.client.transaction(async (tx) => {
    const t = await tx.query<{ id: string }>(
      `INSERT INTO ledger_transactions (reference, type, description, actor_type)
       VALUES ($1, 'ADJUSTMENT', 'Test fixture credit', 'SYSTEM') RETURNING id`,
      [ref],
    );
    const id = t.rows[0]!.id;
    await tx.query(
      `INSERT INTO ledger_entries (transaction_id, account_id, direction, amount_kobo, currency)
       VALUES ($1, $2, 'DEBIT', $4, 'NGN'), ($1, $3, 'CREDIT', $4, 'NGN')`,
      [id, clearingAccount, wallet, amount.toString()],
    );
  });
}

async function insertOrder(userId: string, ref: string, serviceType: string, destination: string, createdAt: string) {
  await tdb.client.query(
    `INSERT INTO orders (reference, user_id, service_type, destination, face_value_kobo, amount_kobo, status, created_at)
     VALUES ($1, $2, $3, $4, 50000, 50000, 'QUOTED', $5)`,
    [ref, userId, serviceType, destination, createdAt],
  );
}

beforeAll(async () => {
  tdb = await createTestDatabase();
  db = tdb.db as unknown as Database;
  userA = await provision("dash-user-a");
  userB = await provision("dash-user-b");
  const acc = await tdb.client.query<{ id: string }>(
    `INSERT INTO ledger_accounts (code, name, type, is_system, allow_negative)
     VALUES ('system:test_clearing', 'Test clearing', 'ASSET', true, true) RETURNING id`,
  );
  clearingAccount = acc.rows[0]!.id;
});

afterAll(async () => {
  await tdb.client.close();
});

describe("dashboard summary", () => {
  it("shows real zero values for a brand-new account", async () => {
    const summary = await getDashboardSummary(db, userA);
    expect(summary.wallet).toMatchObject({ currency: "NGN", status: "ACTIVE", balanceKobo: "0" });
    expect(summary.rewardPoints).toBe("0");
    expect(summary.unreadNotifications).toBe(0);
    expect(summary.recentOrders).toEqual([]);
  });

  it("reads the balance from the ledger", async () => {
    await credit(userA, "TEST-CREDIT-1", 150_050n);
    const summary = await getDashboardSummary(db, userA);
    expect(summary.wallet?.balanceKobo).toBe("150050");
    // The other user's balance is unaffected.
    expect((await getDashboardSummary(db, userB)).wallet?.balanceKobo).toBe("0");
  });

  it("lists only the user's own orders, newest first, with masked destinations", async () => {
    await insertOrder(userA, "FXP-TEST-A1", "AIRTIME", "+2348012345678", "2026-11-29T08:00:00Z");
    await insertOrder(userA, "FXP-TEST-A2", "ELECTRICITY", "45012345678", "2026-11-29T09:00:00Z");
    await insertOrder(userB, "FXP-TEST-B1", "DATA", "+2348099999999", "2026-11-29T09:30:00Z");

    const { recentOrders } = await getDashboardSummary(db, userA);
    expect(recentOrders.map((o) => o.reference)).toEqual(["FXP-TEST-A2", "FXP-TEST-A1"]);
    expect(recentOrders[0]!.destination).toBe("*******5678");
    expect(recentOrders[1]!.destination).toBe("+234801****678");
    expect(JSON.stringify(recentOrders)).not.toContain("2348012345678");

    const b = await getDashboardSummary(db, userB);
    expect(b.recentOrders.map((o) => o.reference)).toEqual(["FXP-TEST-B1"]);
  });

  it("counts only unread in-app notifications", async () => {
    await tdb.client.query(
      `INSERT INTO notifications (user_id, category, type, title, body, read_at)
       VALUES ($1, 'SECURITY', 'test.one', 't', 'b', NULL),
              ($1, 'SECURITY', 'test.two', 't', 'b', now()),
              ($2, 'SECURITY', 'test.three', 't', 'b', NULL)`,
      [userA, userB],
    );
    expect((await getDashboardSummary(db, userA)).unreadNotifications).toBe(1);
  });
});

describe("wallet overview", () => {
  it("returns ledger activity for the user's wallet only", async () => {
    await credit(userA, "TEST-CREDIT-2", 1_000n);
    const a = await getWalletOverview(db, userA);
    expect(a.activity).toHaveLength(2);
    expect(a.activity.every((e) => e.flow === "in")).toBe(true);
    expect(a.activity.map((e) => e.amountKobo).sort()).toEqual(["1000", "150050"]);
    expect(a.activity.map((e) => e.balanceAfterKobo)).toContain("151050");

    const b = await getWalletOverview(db, userB);
    expect(b.wallet?.balanceKobo).toBe("0");
    expect(b.activity).toEqual([]);
  });

  it("returns an empty overview for an unknown user", async () => {
    expect(await getWalletOverview(db, "00000000-0000-4000-8000-000000000000")).toEqual({ wallet: null, activity: [] });
  });
});
