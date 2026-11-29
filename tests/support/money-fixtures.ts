/**
 * TEST FIXTURES for wallet/ledger tests: users (with wallets), verified
 * payments and orders, created directly in the test database.
 */
import { randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Database } from "@/server/db/types";
import { findOrCreateUser } from "@/server/services/users/user-service";
import { creditWalletFromPayment, findWallet } from "@/server/services/wallet/wallet-service";

type Row = Record<string, unknown>;

export async function query<T extends Row>(db: Database, text: ReturnType<typeof sql>): Promise<T[]> {
  return ((await db.execute(text)) as unknown as { rows: T[] }).rows;
}

const rand = () => randomBytes(5).toString("hex").toUpperCase();

export async function createUser(db: Database, label = rand()) {
  const { user } = await findOrCreateUser(
    db,
    { uid: `money-${label}-${rand()}`, email: `money-${label.toLowerCase()}-${rand().toLowerCase()}@test.invalid`, emailVerified: true, authTime: 0 },
    { now: new Date() },
  );
  return user.id;
}

/** A gateway payment row; SUCCESSFUL means "already verified with the gateway". */
export async function createPayment(db: Database, userId: string, amountKobo: bigint, status = "SUCCESSFUL") {
  const wallet = await findWallet(db, userId);
  const [row] = await query<{ id: string }>(
    db,
    sql`INSERT INTO payment_transactions (user_id, wallet_id, provider, environment, reference, amount_kobo, status)
        VALUES (${userId}, ${wallet!.id}, 'PAYSTACK', 'TEST', ${`PAY-TEST-${rand()}`}, ${amountKobo.toString()}, ${status})
        RETURNING id`,
  );
  return row!.id;
}

export async function fund(db: Database, userId: string, amountKobo: bigint) {
  const paymentId = await createPayment(db, userId, amountKobo);
  await creditWalletFromPayment(db, { paymentTransactionId: paymentId, actorType: "SYSTEM" });
  return paymentId;
}

export async function createOrder(db: Database, userId: string, amountKobo: bigint) {
  const [row] = await query<{ id: string }>(
    db,
    sql`INSERT INTO orders (reference, user_id, service_type, destination, face_value_kobo, amount_kobo, status, confirmed_at)
        VALUES (${`FXP-TEST-${rand()}`}, ${userId}, 'AIRTIME', '+2348000000000', ${amountKobo.toString()}, ${amountKobo.toString()}, 'PROCESSING', now())
        RETURNING id`,
  );
  return row!.id;
}

export async function walletBalance(db: Database, userId: string): Promise<bigint> {
  const w = await findWallet(db, userId);
  return w!.balanceKobo;
}

export async function balanceByCode(db: Database, code: string): Promise<bigint> {
  const [row] = await query<{ b: string }>(db, sql`SELECT balance_kobo::text AS b FROM ledger_accounts WHERE code = ${code}`);
  return BigInt(row?.b ?? "0");
}

export async function postingsFor(db: Database, orderId: string) {
  return query<{ type: string }>(db, sql`SELECT type FROM ledger_transactions WHERE order_id = ${orderId} ORDER BY posted_at`);
}
