import "server-only";
import { LlmError } from "./llm-provider";

/**
 * Speech to text for the assistant's voice input. The audio is sent once for
 * transcription and never stored; the user reviews the transcript before
 * anything is sent to the assistant.
 */
export interface SpeechTranscriber {
  readonly name: string;
  readonly model: string;
  readonly configured: boolean;
  transcribe(input: { wav: Uint8Array }): Promise<{ text: string }>;
}

/** Fixed instruction (no per-user values). */
export const TRANSCRIBE_PROMPT =
  "Transcribe the audio exactly. The speaker uses English, Hausa or a mix. Output only the words spoken, in the language spoken, " +
  "with no translation, commentary or quotes. Write phone numbers and amounts as digits. If nothing intelligible is said, output nothing.";

export const MAX_AUDIO_SECONDS = 30;
/** 30 s of 16 kHz mono 16-bit PCM is 960 kB; allow a little for the header and higher rates within the limit. */
export const MAX_WAV_BYTES = 1_000_000;

export interface WavInfo {
  sampleRate: number;
  channels: number;
  bitsPerSample: number;
  seconds: number;
}

/** Validate a PCM WAV file (RIFF/WAVE, 16-bit) and measure it. Returns null if it isn't one. */
export function inspectWav(bytes: Uint8Array): WavInfo | null {
  if (bytes.length < 44) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (o: number) => String.fromCharCode(bytes[o]!, bytes[o + 1]!, bytes[o + 2]!, bytes[o + 3]!);
  if (tag(0) !== "RIFF" || tag(8) !== "WAVE") return null;
  let offset = 12;
  let fmt: Omit<WavInfo, "seconds"> | null = null;
  while (offset + 8 <= bytes.length) {
    const id = tag(offset);
    const size = view.getUint32(offset + 4, true);
    const body = offset + 8;
    if (id === "fmt ") {
      if (size < 16 || body + 16 > bytes.length) return null;
      const format = view.getUint16(body, true);
      if (format !== 1) return null; // PCM only
      fmt = { channels: view.getUint16(body + 2, true), sampleRate: view.getUint32(body + 4, true), bitsPerSample: view.getUint16(body + 14, true) };
    } else if (id === "data") {
      if (!fmt || fmt.bitsPerSample !== 16 || fmt.channels < 1 || fmt.channels > 2) return null;
      if (fmt.sampleRate < 8_000 || fmt.sampleRate > 48_000) return null;
      const dataBytes = Math.min(size, bytes.length - body);
      return { ...fmt, seconds: dataBytes / (fmt.sampleRate * fmt.channels * 2) };
    }
    offset = body + size + (size % 2);
  }
  return null;
}

const TIMEOUT_MS = 30_000;
const RETRIES = 1;

/**
 * Transcription through an OpenAI-compatible chat endpoint that accepts
 * `input_audio` (verified with Google Gemini, 2026-11-29). Free tiers must
 * only receive test audio; production requires the paid tier (see env).
 */
export class OpenAiCompatibleTranscriber implements SpeechTranscriber {
  readonly name = "openai_compatible";
  readonly configured: boolean;

  constructor(
    private readonly opts: {
      apiKey: string | undefined;
      baseUrl: string | undefined;
      model: string | undefined;
      fetchImpl?: typeof fetch;
      sleep?: (ms: number) => Promise<void>;
    },
  ) {
    this.configured = Boolean(opts.apiKey && opts.baseUrl && opts.model);
  }

  get model(): string {
    return this.opts.model ?? "unset";
  }

  async transcribe(input: { wav: Uint8Array }): Promise<{ text: string }> {
    if (!this.configured) throw new LlmError("Voice input is not configured", "NOT_CONFIGURED");
    const sleep = this.opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const body = JSON.stringify({
      model: this.opts.model,
      max_tokens: 400,
      messages: [
        { role: "system", content: TRANSCRIBE_PROMPT },
        { role: "user", content: [{ type: "input_audio", input_audio: { data: Buffer.from(input.wav).toString("base64"), format: "wav" } }] },
      ],
    });
    let res: Response | undefined;
    for (let attempt = 0; ; attempt++) {
      try {
        res = await (this.opts.fetchImpl ?? fetch)(`${this.opts.baseUrl!.replace(/\/+$/, "")}/chat/completions`, {
          method: "POST",
          headers: { authorization: `Bearer ${this.opts.apiKey}`, "content-type": "application/json" },
          body,
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch {
        throw new LlmError("Voice service unreachable", "UNAVAILABLE");
      }
      if ((res.status === 429 || res.status === 503) && attempt < RETRIES) {
        await sleep(1_000);
        continue;
      }
      break;
    }
    if (res.status === 401 || res.status === 403) throw new LlmError("Voice service rejected the credentials", "AUTH");
    if (res.status === 429) throw new LlmError("Voice service rate limit", "RATE_LIMITED");
    if (res.status >= 500) throw new LlmError(`Voice service error (${res.status})`, "UNAVAILABLE");
    if (!res.ok) throw new LlmError(`Voice request rejected (${res.status})`, "BAD_REQUEST");
    let json: { choices?: { message?: { content?: unknown } }[] };
    try {
      json = (await res.json()) as typeof json;
    } catch {
      throw new LlmError("Voice service returned an unreadable response", "UNAVAILABLE");
    }
    const content = json.choices?.[0]?.message?.content;
    const text = typeof content === "string" ? content.replace(/^["'“”\s]+|["'“”\s]+$/g, "").replace(/\s+/g, " ").trim() : "";
    return { text: text.slice(0, 1000) };
  }
}
