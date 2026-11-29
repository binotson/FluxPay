import { describe, expect, it, vi } from "vitest";
import { encodeWav } from "@/lib/voice/wav";
import { OpenAiCompatibleTranscriber, TRANSCRIBE_PROMPT } from "./transcriber";

vi.mock("server-only", () => ({}));

const wav = encodeWav(new Float32Array(1600), 16_000);
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

describe("OpenAiCompatibleTranscriber (simulated HTTP)", () => {
  it("sends the WAV as input_audio with the fixed prompt, and cleans the text", async () => {
    let sent: Record<string, unknown> = {};
    let url = "";
    const fetchImpl = (async (u: string, init: RequestInit) => {
      url = u;
      sent = JSON.parse(String(init.body));
      return reply(200, { choices: [{ message: { content: '  "Buy 1 GB of MTN data for 08011111111."\n' } }] });
    }) as unknown as typeof fetch;
    const t = new OpenAiCompatibleTranscriber({ apiKey: "k", baseUrl: "https://x.invalid/v1beta/openai/", model: "m", fetchImpl });
    expect(await t.transcribe({ wav })).toEqual({ text: "Buy 1 GB of MTN data for 08011111111." });
    expect(url).toBe("https://x.invalid/v1beta/openai/chat/completions");
    expect(sent).toMatchObject({
      model: "m",
      messages: [
        { role: "system", content: TRANSCRIBE_PROMPT },
        { role: "user", content: [{ type: "input_audio", input_audio: { format: "wav", data: Buffer.from(wav).toString("base64") } }] },
      ],
    });
  });

  it("is not configured without a key, and maps errors", async () => {
    expect(new OpenAiCompatibleTranscriber({ apiKey: undefined, baseUrl: "https://x.invalid", model: "m" }).configured).toBe(false);
    const mk = (status: number) =>
      new OpenAiCompatibleTranscriber({ apiKey: "k", baseUrl: "https://x.invalid", model: "m", sleep: async () => {}, fetchImpl: (async () => reply(status, {})) as unknown as typeof fetch });
    await expect(mk(401).transcribe({ wav })).rejects.toMatchObject({ kind: "AUTH" });
    await expect(mk(429).transcribe({ wav })).rejects.toMatchObject({ kind: "RATE_LIMITED" });
    await expect(mk(503).transcribe({ wav })).rejects.toMatchObject({ kind: "UNAVAILABLE" });
    await expect(mk(400).transcribe({ wav })).rejects.toMatchObject({ kind: "BAD_REQUEST" });
    const empty = new OpenAiCompatibleTranscriber({ apiKey: "k", baseUrl: "https://x.invalid", model: "m", fetchImpl: (async () => reply(200, { choices: [{ message: { content: null } }] })) as unknown as typeof fetch });
    expect(await empty.transcribe({ wav })).toEqual({ text: "" });
  });
});
