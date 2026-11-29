/**
 * Phase 10 voice input (PGlite; SIMULATED transcriber, model and supplier).
 * Voice only fills the message box: it never sends a message or buys anything.
 */
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { POST as messageRoute } from "@/app/api/v1/assistant/messages/route";
import { POST as transcribeRoute } from "@/app/api/v1/assistant/transcribe/route";
import { POST as createSession } from "@/app/api/v1/auth/session/route";
import { overrideDeps, resetDeps } from "@/server/container";
import { aiConversations, aiMessages, aiUsage, orders, users } from "@/server/db/schema";
import type { Database } from "@/server/db/types";
import { encodeWav, VOICE_SAMPLE_RATE } from "@/lib/voice/wav";
import { createTestDatabase, type TestDatabase } from "../db/test-database";
import { call, sessionCookieFrom } from "../support/api";
import { FakeIdentityProvider } from "../support/fake-identity";
import { FakeLlmProvider } from "../support/fake-llm";
import { SimulatedTranscriber } from "../support/fake-transcriber";
import { SimulatedVtuProvider } from "../support/fake-vtu";

let tdb: TestDatabase;
let db: Database;
let idp: FakeIdentityProvider;
let stt: SimulatedTranscriber;
let llm: FakeLlmProvider;
const clock = new Date("2026-11-29T10:00:00Z");
let n = 0;

async function customer() {
  n += 1;
  const uid = `voice-${n}`;
  idp.addUser({ uid, email: `voice${n}@test.invalid`, emailVerified: true });
  const r = await call(createSession, "POST", "/api/v1/auth/session", {
    body: { idToken: idp.issueIdToken(uid, { authTime: Math.floor(clock.getTime() / 1000) }) },
    ip: `198.21.0.${n}`,
  });
  const [u] = await db.select({ id: users.id }).from(users).where(eq(users.firebaseUid, uid));
  return { cookie: sessionCookieFrom(r.res)!, userId: u!.id };
}

const wavOf = (seconds: number) => encodeWav(new Float32Array(Math.round(seconds * VOICE_SAMPLE_RATE)).map((_, i) => Math.sin(i / 8) * 0.3), VOICE_SAMPLE_RATE);
const upload = (cookie: string | undefined, bytes: Uint8Array, contentType = "audio/wav") =>
  call(transcribeRoute, "POST", "/api/v1/assistant/transcribe", { cookie, rawBody: bytes, headers: { "content-type": contentType } });

beforeAll(async () => {
  tdb = await createTestDatabase();
  db = tdb.db as unknown as Database;
  idp = new FakeIdentityProvider();
});

afterAll(async () => {
  resetDeps();
  await tdb.client.close();
});

beforeEach(() => {
  stt = new SimulatedTranscriber();
  llm = new FakeLlmProvider();
  overrideDeps({ db, identity: idp, vtu: new SimulatedVtuProvider(), llm, transcriber: stt, now: () => clock });
});

describe("POST /assistant/transcribe", () => {
  it("returns the transcript only: no message is sent, nothing is bought, the audio isn't kept", async () => {
    const c = await customer();
    const r = await upload(c.cookie, wavOf(3));
    expect(r.status).toBe(200);
    expect(r.json.data).toEqual({ text: "Buy 1GB MTN data for 08031234567" });
    expect(llm.requests).toHaveLength(0);
    expect(await db.select().from(aiMessages).where(eq(aiMessages.userId, c.userId))).toHaveLength(0);
    expect(await db.select().from(orders).where(eq(orders.userId, c.userId))).toHaveLength(0);
    const [usage] = await db.select().from(aiUsage).where(and(eq(aiUsage.userId, c.userId), eq(aiUsage.kind, "stt")));
    expect(usage).toMatchObject({ provider: "simulated", model: "simulated-stt", audioSeconds: 3, success: true });
  });

  it("requires a signed-in user", async () => {
    expect((await upload(undefined, wavOf(1))).status).toBe(401);
    expect(stt.calls).toHaveLength(0);
  });

  it("is 503 when voice isn't configured (e.g. Anthropic, which takes no audio)", async () => {
    const c = await customer();
    stt.configured = false;
    const r = await upload(c.cookie, wavOf(1));
    expect(r.status).toBe(503);
    expect(r.json.error?.message).toMatch(/type your message/);
  });

  it.each([
    ["wrong content type", () => wavOf(1), "audio/webm", 415],
    ["not a WAV file", () => new TextEncoder().encode("x".repeat(500)), "audio/wav", 415],
    ["too short", () => wavOf(0.1), "audio/wav", 400],
    ["over 30 seconds", () => encodeWav(new Float32Array(32 * 8_000), 8_000), "audio/wav", 413],
    ["over the size limit", () => new Uint8Array(1_000_001), "audio/wav", 413],
  ] as const)("rejects %s before calling the transcriber", async (_label, make, type, status) => {
    const c = await customer();
    expect((await upload(c.cookie, make(), type)).status).toBe(status);
    expect(stt.calls).toHaveLength(0);
  });

  it("turns provider failures into a friendly 503 and records them", async () => {
    const c = await customer();
    stt.next = "UNAVAILABLE";
    const r = await upload(c.cookie, wavOf(2));
    expect(r.status).toBe(503);
    expect(r.json.error?.message).toMatch(/try again or type/);
    const [usage] = await db.select().from(aiUsage).where(and(eq(aiUsage.userId, c.userId), eq(aiUsage.kind, "stt")));
    expect(usage).toMatchObject({ success: false, errorCode: "UNAVAILABLE" });
  });

  it("is rate limited per user (20 per 10 minutes)", async () => {
    const c = await customer();
    for (let i = 0; i < 20; i++) expect((await upload(c.cookie, wavOf(0.5))).status).toBe(200);
    expect((await upload(c.cookie, wavOf(0.5))).status).toBe(429);
  });
});

describe("sending a reviewed voice message", () => {
  it("stores what the user sent and the raw transcript, and marks the conversation as voice", async () => {
    const c = await customer();
    llm.script = () => ({ text: "Sure." });
    const r = await call(messageRoute, "POST", "/api/v1/assistant/messages", {
      cookie: c.cookie,
      body: { message: "Buy 1GB MTN data for 08031234568", voiceTranscript: "Buy 1GB MTN data for 08031234567" },
    });
    expect(r.status).toBe(200);
    const [msg] = await db.select().from(aiMessages).where(and(eq(aiMessages.userId, c.userId), eq(aiMessages.role, "user")));
    expect(msg).toMatchObject({ content: "Buy 1GB MTN data for 08031234568", transcript: "Buy 1GB MTN data for 08031234567" });
    const [conv] = await db.select().from(aiConversations).where(eq(aiConversations.id, r.json.data.conversationId));
    expect(conv!.channel).toBe("VOICE");
    // The model sees what the user reviewed and sent, not the raw transcript.
    expect(JSON.stringify(llm.requests[0]!.messages)).toContain("08031234568");
    expect(JSON.stringify(llm.requests[0]!.messages)).not.toContain("08031234567");
  });

  it("typed messages store no transcript", async () => {
    const c = await customer();
    llm.script = () => ({ text: "Hello." });
    await call(messageRoute, "POST", "/api/v1/assistant/messages", { cookie: c.cookie, body: { message: "Hi" } });
    const [msg] = await db.select().from(aiMessages).where(and(eq(aiMessages.userId, c.userId), eq(aiMessages.role, "user")));
    expect(msg!.transcript).toBeNull();
  });
});
