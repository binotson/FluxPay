/**
 * Migration 0004 (ledger entry sequence) applied to a database that already
 * has ledger history, as an upgraded production database would.
 */
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database } from "@/server/db/types";
import { verifyLedger } from "@/server/services/ledger/verify";

let dir: string;
let client: PGlite;

async function migrationsUpTo(tag: string): Promise<string> {
  const target = path.join(dir, `upto-${tag}`);
  await cp("drizzle", target, { recursive: true });
  const journalPath = path.join(target, "meta", "_journal.json");
  const journal = JSON.parse(await readFile(journalPath, "utf8")) as { entries: { tag: string }[] };
  const idx = journal.entries.findIndex((e) => e.tag === tag);
  journal.entries = journal.entries.slice(0, idx + 1);
  await writeFile(journalPath, JSON.stringify(journal));
  return target;
}

async function q<T>(text: string, params: unknown[] = []) {
  return (await client.query<T>(text, params)).rows;
}

beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "fluxpay-mig-"));
  client = new PGlite();
  const db = drizzle(client);
  await migrate(db, { migrationsFolder: await migrationsUpTo("0003_system_ledger_accounts") });

  // Ledger history created by the pre-0004 schema (TEST FIXTURES).
  const [user] = await q<{ id: string }>(
    `INSERT INTO users (firebase_uid, email, referral_code) VALUES ('mig-user', 'mig@test.invalid', 'MIGTEST01') RETURNING id`,
  );
  const [acc] = await q<{ id: string }>(
    `INSERT INTO ledger_accounts (code, name, type, user_id) VALUES ($1, 'Customer wallet', 'LIABILITY', $2) RETURNING id`,
    [`customer_wallet:${user!.id}`, user!.id],
  );
  const [clearing] = await q<{ id: string }>(`SELECT id FROM ledger_accounts WHERE code = 'system:paystack_clearing'`);
  for (let i = 1; i <= 3; i++) {
    await client.transaction(async (tx) => {
      const t = await tx.query<{ id: string }>(
        `INSERT INTO ledger_transactions (reference, type, description, actor_type) VALUES ($1, 'ADJUSTMENT', 'pre-0004 fixture', 'SYSTEM') RETURNING id`,
        [`PRE-0004-${i}`],
      );
      await tx.query(
        `INSERT INTO ledger_entries (transaction_id, account_id, direction, amount_kobo, currency)
         VALUES ($1, $2, 'CREDIT', $4, 'NGN'), ($1, $3, 'DEBIT', $4, 'NGN')`,
        [t.rows[0]!.id, acc!.id, clearing!.id, (i * 1000).toString()],
      );
    });
  }

  await migrate(db, { migrationsFolder: "drizzle" });
});

afterAll(async () => {
  await client.close();
  await rm(dir, { recursive: true, force: true });
});

describe("migration 0004 on existing ledger history", () => {
  it("numbers existing entries 1..N per account and records the last number", async () => {
    const rows = await q<{ seq: string; after: string }>(
      `SELECT e.account_seq::text AS seq, e.balance_after_kobo::text AS after
         FROM ledger_entries e JOIN ledger_accounts a ON a.id = e.account_id
        WHERE a.code LIKE 'customer_wallet:%' ORDER BY e.account_seq`,
    );
    expect(rows).toEqual([
      { seq: "1", after: "1000" },
      { seq: "2", after: "3000" },
      { seq: "3", after: "6000" },
    ]);
    const [acc] = await q<{ last: string }>(`SELECT last_entry_seq::text AS last FROM ledger_accounts WHERE code LIKE 'customer_wallet:%'`);
    expect(acc!.last).toBe("3");
  });

  it("re-enables the guards and continues the sequence for new postings", async () => {
    const [acc] = await q<{ id: string }>(`SELECT id FROM ledger_accounts WHERE code LIKE 'customer_wallet:%'`);
    const [clearing] = await q<{ id: string }>(`SELECT id FROM ledger_accounts WHERE code = 'system:paystack_clearing'`);
    await client.transaction(async (tx) => {
      const t = await tx.query<{ id: string }>(
        `INSERT INTO ledger_transactions (reference, type, description, actor_type) VALUES ('POST-0004', 'ADJUSTMENT', 'after', 'SYSTEM') RETURNING id`,
      );
      await tx.query(
        `INSERT INTO ledger_entries (transaction_id, account_id, direction, amount_kobo, currency)
         VALUES ($1, $2, 'CREDIT', 500, 'NGN'), ($1, $3, 'DEBIT', 500, 'NGN')`,
        [t.rows[0]!.id, acc!.id, clearing!.id],
      );
    });
    const [latest] = await q<{ seq: string; after: string }>(
      `SELECT account_seq::text AS seq, balance_after_kobo::text AS after FROM ledger_entries WHERE account_id = $1 ORDER BY account_seq DESC LIMIT 1`,
      [acc!.id],
    );
    expect(latest).toEqual({ seq: "4", after: "6500" });

    await expect(q(`UPDATE ledger_entries SET account_seq = 99 WHERE account_id = $1`, [acc!.id])).rejects.toThrow(/append-only/);
    await expect(q(`UPDATE ledger_accounts SET last_entry_seq = 99 WHERE id = $1`, [acc!.id])).rejects.toThrow(
      /only change through ledger entries/,
    );
    await expect(
      q(`INSERT INTO ledger_accounts (code, name, type, is_system, last_entry_seq) VALUES ('system:forged', 'x', 'ASSET', true, 5)`),
    ).rejects.toThrow(/zero balance/);
  });

  it("leaves a ledger that passes verification", async () => {
    const report = await verifyLedger(drizzle(client) as unknown as Database);
    expect(report.issues).toEqual([]);
  });
});
