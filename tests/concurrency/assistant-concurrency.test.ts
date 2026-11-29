/**
 * An assistant confirmation card tapped many times at once (real
 * multi-connection PostgreSQL 17; SIMULATED model and supplier): exactly one
 * purchase and one charge.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Database } from "@/server/db/types";
import { approveConfirmation, sendMessage } from "@/server/services/assistant/assistant-service";
import { verifyLedger } from "@/server/services/ledger/verify";
import { call, FakeLlmProvider, lastToolResults } from "../support/fake-llm";
import { SimulatedVtuProvider } from "../support/fake-vtu";
import { createUser, fund, walletBalance } from "../support/money-fixtures";
import { standardCatalogue } from "../support/order-fixtures";
import { startRealPostgres, type RealPostgres } from "../support/real-postgres";

let pg: RealPostgres;
let db: Database;

beforeAll(async () => {
  pg = await startRealPostgres({ poolSize: 20 });
  db = pg.db;
}, 120_000);

afterAll(async () => {
  await pg?.close();
}, 60_000);

describe("assistant confirmations under concurrency", () => {
  it("8 simultaneous taps on one card buy once", async () => {
    const vtu = new SimulatedVtuProvider();
    const llm = new FakeLlmProvider();
    const now = () => new Date();
    await standardCatalogue(db, vtu, await createUser(db, "AIADMIN"));
    const user = await createUser(db, "AITAP");
    await fund(db, user, 100_000n);

    llm.script = (req) =>
      lastToolResults(req).length ? { text: "Tap Confirm." } : { toolCalls: [call("prepare_purchase", { productSlug: "mtn-1gb", destination: "08031234567" })] };
    const reply = await sendMessage({ db, vtu, llm, now }, { userId: user, text: "1GB MTN 08031234567" });
    const card = reply.cards[0]!;
    const before = vtu.purchases.length;

    const results = await Promise.allSettled(
      Array.from({ length: 8 }, () => approveConfirmation({ db, vtu, now }, { userId: user, confirmationId: card.confirmationId, token: card.token })),
    );
    const rejected = results.filter((r) => r.status === "rejected").map((r) => String((r as PromiseRejectedResult).reason));
    // Every tap either returns the order or a clean conflict; never a second purchase.
    for (const r of rejected) expect(r).toMatch(/already been confirmed|ApiError/);
    expect(vtu.purchases.length - before).toBe(1);
    expect(await walletBalance(db, user)).toBe(45_000n);
    expect((await verifyLedger(db)).issues).toEqual([]);
  });
});
