import { describe, expect, it, vi } from "vitest";
import { inspectWav } from "@/server/integrations/ai/transcriber";
import { encodeWav, rmsLevel, VOICE_SAMPLE_RATE } from "./wav";

vi.mock("server-only", () => ({}));

describe("encodeWav", () => {
  it("writes a 16 kHz mono 16-bit PCM file the server accepts, with the right duration", () => {
    const samples = new Float32Array(VOICE_SAMPLE_RATE * 2).map((_, i) => Math.sin(i / 10) * 0.5);
    const wav = encodeWav(samples, VOICE_SAMPLE_RATE);
    expect(wav.byteLength).toBe(44 + samples.length * 2);
    expect(inspectWav(wav)).toEqual({ sampleRate: 16_000, channels: 1, bitsPerSample: 16, seconds: 2 });
  });

  it("clips out-of-range samples instead of wrapping", () => {
    const wav = encodeWav(new Float32Array([2, -2, 0]), VOICE_SAMPLE_RATE);
    const view = new DataView(wav.buffer);
    expect(view.getInt16(44, true)).toBe(32767);
    expect(view.getInt16(46, true)).toBe(-32768);
    expect(view.getInt16(48, true)).toBe(0);
  });

  it("measures loudness to skip silent recordings", () => {
    expect(rmsLevel(new Float32Array(100))).toBe(0);
    expect(rmsLevel(new Float32Array(100).fill(0.5))).toBeCloseTo(0.5);
  });
});

describe("inspectWav rejects what isn't 16-bit PCM WAV", () => {
  it.each([
    ["too short", new Uint8Array(10)],
    ["not RIFF", new TextEncoder().encode("ID3".padEnd(64, "x"))],
  ])("%s", (_label, bytes) => {
    expect(inspectWav(bytes)).toBeNull();
  });

  it("8-bit audio and absurd sample rates", () => {
    const wav = encodeWav(new Float32Array(1000), VOICE_SAMPLE_RATE);
    const eightBit = wav.slice();
    new DataView(eightBit.buffer).setUint16(34, 8, true);
    expect(inspectWav(eightBit)).toBeNull();
    const fast = wav.slice();
    new DataView(fast.buffer).setUint32(24, 192_000, true);
    expect(inspectWav(fast)).toBeNull();
  });
});
