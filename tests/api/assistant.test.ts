/**
 * The assistant end to end through the HTTP handlers on PGlite, with a
 * SIMULATED model and a SIMULATED supplier. The point of these tests: the
 * model can look up and prepare, but only the user's tap can pay.
 */
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { POST as approveRoute } from "@/app/api/v1/assistant/confirmations/[id]/approve/route";
import { POST as declineRoute } from "@/app/api/v1/assistant/confirmations/[id]/decline/route";
import { GET as getConversation } from "@/app/api/v1/assistant/conversations/[id]/route";
import { POST as messageRoute } from "@/app/api/v1/assistant/messages/route";
import { POST as createSession } from "@/app/api/v1/auth/session/route";
import { overrideDeps, resetDeps } from "@/server/container";
import { aiActionConfirmations, aiMessages, aiUsage, orders, users } from "@/server/db/schema";
import type { Database } from "@/server/db/types";
import { LlmError } from "@/server/integrations/ai/llm-provider";
import { MAX_TOOL_ROUNDS, SYSTEM_PROMPT } from "@/server/services/assistant/assistant-service";
import { TOOL_SPECS } from "@/server/services/assistant/tools";
import { verifyLedger } from "@/server/services/ledger/verify";
import { createTestDatabase, type TestDatabase } from "../db/test-database";
import { call as callApi, callWithParams, sessionCookieFrom } from "../support/api";
import { FakeIdentityProvider } from "../support/fake-identity";
import { call, FakeLlmProvider, lastToolResults } from "../support/fake-llm";
import { SimulatedVtuProvider } from "../support/fake-vtu";
import { fund, walletBalance } from "../support/money-fixtures";
import { standardCatalogue } from "../support/order-fixtures";

let tdb: TestDatabase;
let db: Database;
let idp: FakeIdentityProvider;
let vtu: SimulatedVtuProvider;
let llm: FakeLlmProvider;
let clock: Date;
let n = 0;

async function customer(opts: { verified?: boolean; fundKobo?: bigint } = {}) {
  n += 1;
  const uid = `ai-${n}`;
  idp.addUser({ uid, email: `ai${n}@test.invalid`, emailVerified: opts.verified ?? true });
  const r = await callApi(createSession, "POST", "/api/v1/auth/session", {
    body: { idToken: idp.issueIdToken(uid, { authTime: Math.floor(clock.getTime() / 1000) }) },
    ip: `198.20.0.${n}`,
  });
  const [u] = await db.select({ id: users.id }).from(users).where(eq(users.firebaseUid, uid));
  if (opts.fundKobo) await fund(db, u!.id, opts.fundKobo);
  return { cookie: sessionCookieFrom(r.res)!, userId: u!.id };
}

const say = (cookie: string, message: string, conversationId?: string) =>
  callApi(messageRoute, "POST", "/api/v1/assistant/messages", { cookie, body: { message, ...(conversationId ? { conversationId } : {}) } });

const approve = (cookie: string, id: string, token: string) =>
  callWithParams(approveRoute, { id }, "POST", "/x", { cookie, body: { token } });

/** Script: prepare 1GB data for the number, then answer. */
function preparesData(destination = "08031234567") {
  return (req: Parameters<FakeLlmProvider["script"]>[0], i: number) => {
    const results = lastToolResults(req);
    if (results.length === 0) return { toolCalls: [call("prepare_purchase", { productSlug: "mtn-1gb", destination })] };
    return { text: `Ready: please tap Confirm. (${results[0]!.isError ? "error" : "ok"} #${i})` };
  };
}

beforeAll(async () => {
  tdb = await createTestDatabase();
  db = tdb.db as unknown as Database;
  idp = new FakeIdentityProvider();
  vtu = new SimulatedVtuProvider();
  clock = new Date("2026-11-29T10:00:00Z");
  overrideDeps({ db, identity: idp, vtu, now: () => clock });
  const admin = await customer();
  await standardCatalogue(db, vtu, admin.userId);
});

afterAll(async () => {
  resetDeps();
  await tdb.client.close();
});

beforeEach(() => {
  llm = new FakeLlmProvider();
  overrideDeps({ db, identity: idp, vtu, llm, now: () => clock });
});

describe("the model's capabilities", () => {
  it("has no tool that can pay, and no tool takes a user id", () => {
    const names = TOOL_SPECS.map((t) => t.name);
    expect(names).toEqual(["search_products", "list_providers", "get_wallet_balance", "prepare_purchase", "get_recent_orders", "get_order_status"]);
    for (const t of TOOL_SPECS) {
      const props = Object.keys((t.inputSchema as { properties: Record<string, unknown> }).properties);
      expect(props.filter((p) => /user|account|owner|customer/i.test(p)), t.name).toEqual([]);
      expect(t.inputSchema).toMatchObject({ type: "object", additionalProperties: false });
    }
  });

  it("uses a frozen system prompt with no per-user data", async () => {
    const c = await customer();
    await say(c.cookie, "hi");
    expect(llm.requests[0]!.system).toBe(SYSTEM_PROMPT);
    expect(llm.requests[0]!.system).not.toMatch(/ai\d+@|test\.invalid|\d{4}-\d{2}-\d{2}/);
    expect(llm.requests[0]!.userRef).toMatch(/^[0-9a-f]{32}$/);
  });
});

describe("conversations", () => {
  it("replies, stores the exchange, and records usage and cost", async () => {
    const c = await customer();
    const r = await say(c.cookie, "Hello");
    expect(r.status).toBe(200);
    expect(r.json.data).toMatchObject({ message: { text: "Hello! How can I help?" }, cards: [] });
    const conv = await callWithParams(getConversation, { id: r.json.data.conversationId }, "GET", "/x", { cookie: c.cookie });
    expect(conv.json.data.messages.map((m: { role: string; text: string }) => [m.role, m.text])).toEqual([
      ["user", "Hello"],
      ["assistant", "Hello! How can I help?"],
    ]);
    const usage = await db.select().from(aiUsage).where(eq(aiUsage.userId, c.userId));
    expect(usage).toHaveLength(1);
    expect(usage[0]).toMatchObject({ success: true, inputTokens: 100, outputTokens: 20, costMicroUsd: 12n });
  });

  it("sends earlier turns as text only (no tool traffic) and keeps conversations private", async () => {
    const c = await customer({ fundKobo: 10_000n });
    llm.script = (req) => (lastToolResults(req).length ? { text: "You have ₦100.00." } : { toolCalls: [call("get_wallet_balance", {})] });
    const first = await say(c.cookie, "What's my balance?");
    llm.script = () => ({ text: "Anything else?" });
    await say(c.cookie, "Thanks", first.json.data.conversationId);
    const second = llm.requests[llm.requests.length - 1]!;
    expect(second.messages).toEqual([
      { role: "user", text: "What's my balance?" },
      { role: "assistant", text: "You have ₦100.00.", toolCalls: [] },
      { role: "user", text: "Thanks" },
    ]);

    const other = await customer();
    expect((await say(other.cookie, "hi", first.json.data.conversationId)).status).toBe(404);
    expect((await callWithParams(getConversation, { id: first.json.data.conversationId }, "GET", "/x", { cookie: other.cookie })).status).toBe(404);
  });

  it("is unavailable without a configured model", async () => {
    llm.configured = false;
    const c = await customer();
    expect((await say(c.cookie, "hi")).status).toBe(503);
  });

  it("degrades gracefully on model errors and refusals", async () => {
    const c = await customer();
    llm.script = () => new LlmError("down", "UNAVAILABLE");
    expect((await say(c.cookie, "hi")).json.data.message.text).toMatch(/temporarily unavailable/);
    const [failed] = await db.select().from(aiUsage).where(and(eq(aiUsage.userId, c.userId), eq(aiUsage.success, false)));
    expect(failed).toMatchObject({ errorCode: "UNAVAILABLE" });

    llm.script = () => ({ stop: "refusal", text: "" });
    expect((await say(c.cookie, "something bad")).json.data.message.text).toMatch(/can't help with that/);
  });

  it("stops a runaway tool loop", async () => {
    const c = await customer();
    llm.script = () => ({ toolCalls: [call("get_wallet_balance", {})] });
    const r = await say(c.cookie, "loop forever");
    expect(llm.requests).toHaveLength(MAX_TOOL_ROUNDS);
    expect(r.json.data.message.text).toMatch(/couldn't finish/);
  });

  it("rate-limits per user", async () => {
    const c = await customer();
    for (let i = 0; i < 20; i++) expect((await say(c.cookie, `m${i}`)).status).toBe(200);
    const r = await say(c.cookie, "one too many");
    expect(r.status).toBe(429);
  });

  it("validates input", async () => {
    const c = await customer();
    expect((await say(c.cookie, "")).status).toBe(400);
    expect((await say(c.cookie, "x".repeat(1001))).status).toBe(400);
    expect((await callApi(messageRoute, "POST", "/x", { cookie: c.cookie, body: { message: "hi", userId: "someone-else" } })).status).toBe(400);
  });
});

describe("preparing a purchase", () => {
  it("creates a quote and a confirmation card; the model never sees the token; nothing is charged", async () => {
    const c = await customer({ fundKobo: 100_000n });
    llm.script = preparesData();
    const r = await say(c.cookie, "Buy me 1GB MTN data for 08031234567");
    const card = r.json.data.cards[0];
    expect(card).toMatchObject({ productName: "MTN 1GB 30 days", destination: "+2348031234567", amountKobo: "55000" });
    expect(card.token).toMatch(/^[A-Za-z0-9_-]{43}$/);

    // What the model saw: the quote, not the token.
    const toolResult = lastToolResults(llm.requests[1]!)[0]!;
    expect(toolResult.isError).toBe(false);
    expect(toolResult.content).toContain("awaiting_user_confirmation");
    expect(toolResult.content).not.toContain(card.token);
    expect(JSON.stringify(llm.requests)).not.toContain(card.token);

    const [order] = await db.select().from(orders).where(eq(orders.id, card.orderId));
    expect(order).toMatchObject({ status: "QUOTED", channel: "AI_TEXT", userId: c.userId });
    const [conf] = await db.select().from(aiActionConfirmations).where(eq(aiActionConfirmations.id, card.confirmationId));
    expect(conf).toMatchObject({ status: "PENDING", userId: c.userId, action: "CONFIRM_PURCHASE" });
    expect(conf!.tokenHash).not.toBe(card.token);
    expect(await walletBalance(db, c.userId)).toBe(100_000n);
  });

  it("rejects tool input that tries to act for another user or adds fields", async () => {
    const victim = await customer({ fundKobo: 100_000n });
    const attacker = await customer();
    llm.script = (req) =>
      lastToolResults(req).length
        ? { text: "done" }
        : { toolCalls: [call("prepare_purchase", { productSlug: "mtn-1gb", destination: "08031234567", userId: victim.userId })] };
    const r = await say(attacker.cookie, "buy for them");
    expect(r.json.data.cards).toEqual([]);
    expect(lastToolResults(llm.requests[1]!)[0]).toMatchObject({ isError: true });
    expect(await db.select().from(orders).where(eq(orders.userId, victim.userId))).toEqual([]);
  });

  it("returns supplier and validation problems to the model as errors, not crashes", async () => {
    const c = await customer();
    llm.script = (req) =>
      lastToolResults(req).length ? { text: "That number looks wrong." } : { toolCalls: [call("prepare_purchase", { productSlug: "mtn-1gb", destination: "12345" })] };
    const r = await say(c.cookie, "buy data for 12345");
    expect(r.status).toBe(200);
    expect(lastToolResults(llm.requests[1]!)[0]).toMatchObject({ isError: true, content: expect.stringMatching(/valid Nigerian phone number/) });
  });
});

describe("only the user's tap pays", () => {
  async function prepared(fundKobo = 100_000n) {
    const c = await customer({ fundKobo });
    llm.script = preparesData();
    const r = await say(c.cookie, "1GB MTN for 08031234567");
    return { c, card: r.json.data.cards[0] as { confirmationId: string; token: string; orderId: string } };
  }

  it("pays exactly once with the right token; replays return the same order", async () => {
    const { c, card } = await prepared();
    const purchasesBefore = vtu.purchases.length;
    const r = await approve(c.cookie, card.confirmationId, card.token);
    expect(r.status).toBe(200);
    expect(r.json.data).toMatchObject({ status: "SUCCESSFUL", id: card.orderId });
    expect(await walletBalance(db, c.userId)).toBe(45_000n);

    const again = await approve(c.cookie, card.confirmationId, card.token);
    expect(again.json.data.id).toBe(card.orderId);
    expect(vtu.purchases.length - purchasesBefore).toBe(1);
    expect(await walletBalance(db, c.userId)).toBe(45_000n);

    const [conf] = await db.select().from(aiActionConfirmations).where(eq(aiActionConfirmations.id, card.confirmationId));
    expect(conf!.status).toBe("CONSUMED");
    const msgs = await db.select().from(aiMessages).where(and(eq(aiMessages.userId, c.userId), eq(aiMessages.role, "assistant")));
    expect(msgs.some((m) => m.content?.startsWith("Done:"))).toBe(true);
  });

  it("refuses a wrong token, another user, or an unverified email", async () => {
    const { c, card } = await prepared();
    expect((await approve(c.cookie, card.confirmationId, "A".repeat(43))).status).toBe(403);
    const other = await customer({ fundKobo: 100_000n });
    expect((await approve(other.cookie, card.confirmationId, card.token)).status).toBe(404);
    const unverified = await customer({ verified: false });
    expect((await approve(unverified.cookie, card.confirmationId, card.token)).json.error?.code).toBe("EMAIL_NOT_VERIFIED");
    expect(await walletBalance(db, c.userId)).toBe(100_000n);
  });

  it("expires with the quote", async () => {
    const { c, card } = await prepared();
    clock = new Date(clock.getTime() + 6 * 60_000);
    const r = await approve(c.cookie, card.confirmationId, card.token);
    expect(r.json.error?.code).toBe("QUOTE_EXPIRED");
    const [conf] = await db.select().from(aiActionConfirmations).where(eq(aiActionConfirmations.id, card.confirmationId));
    expect(conf!.status).toBe("EXPIRED");
    expect(await walletBalance(db, c.userId)).toBe(100_000n);
  });

  it("refuses if the order no longer matches what was shown", async () => {
    const { c, card } = await prepared();
    await db.update(orders).set({ destination: "+2348099999999" }).where(eq(orders.id, card.orderId));
    expect((await approve(c.cookie, card.confirmationId, card.token)).status).toBe(409);
    expect(await walletBalance(db, c.userId)).toBe(100_000n);
  });

  it("cancel withdraws the quote; it cannot be paid afterwards", async () => {
    const { c, card } = await prepared();
    const d = await callWithParams(declineRoute, { id: card.confirmationId }, "POST", "/x", { cookie: c.cookie, body: { token: card.token } });
    expect(d.status).toBe(200);
    const [order] = await db.select().from(orders).where(eq(orders.id, card.orderId));
    expect(order!.status).toBe("CANCELLED");
    expect((await approve(c.cookie, card.confirmationId, card.token)).status).toBe(409);
  });

  it("insufficient funds keeps the card usable until it expires", async () => {
    const { c, card } = await prepared(10_000n);
    expect((await approve(c.cookie, card.confirmationId, card.token)).json.error?.code).toBe("INSUFFICIENT_FUNDS");
    await fund(db, c.userId, 100_000n);
    expect((await approve(c.cookie, card.confirmationId, card.token)).json.data.status).toBe("SUCCESSFUL");
  });

  it("leaves the ledger consistent", async () => {
    expect((await verifyLedger(db)).issues).toEqual([]);
  });
});
