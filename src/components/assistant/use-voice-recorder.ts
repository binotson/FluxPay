"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { encodeWav, MAX_VOICE_SECONDS, rmsLevel, VOICE_SAMPLE_RATE } from "@/lib/voice/wav";

export type RecorderState = "idle" | "recording" | "processing";

/** Below this RMS level the recording is treated as silence and not uploaded. */
const SILENCE_RMS = 0.005;

type AudioContextCtor = typeof AudioContext;
function audioContextCtor(): AudioContextCtor | undefined {
  const w = window as unknown as { AudioContext?: AudioContextCtor; webkitAudioContext?: AudioContextCtor };
  return w.AudioContext ?? w.webkitAudioContext;
}

function isSupported(): boolean {
  return (
    typeof navigator !== "undefined" &&
    !!navigator.mediaDevices?.getUserMedia &&
    typeof MediaRecorder !== "undefined" &&
    !!audioContextCtor() &&
    typeof OfflineAudioContext !== "undefined"
  );
}
const noop = () => () => {};

/** Decode whatever the browser recorded (webm/opus, mp4/aac, …) to 16 kHz mono WAV. */
async function toWav(blob: Blob): Promise<{ wav: Uint8Array; silent: boolean }> {
  const Ctx = audioContextCtor()!;
  const ctx = new Ctx();
  try {
    const decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
    const seconds = Math.min(decoded.duration, MAX_VOICE_SECONDS);
    const offline = new OfflineAudioContext(1, Math.max(1, Math.ceil(seconds * VOICE_SAMPLE_RATE)), VOICE_SAMPLE_RATE);
    const source = offline.createBufferSource();
    source.buffer = decoded;
    source.connect(offline.destination); // down-mixed to mono and resampled by the offline context
    source.start();
    const rendered = await offline.startRendering();
    const samples = rendered.getChannelData(0);
    return { wav: encodeWav(samples, VOICE_SAMPLE_RATE), silent: rmsLevel(samples) < SILENCE_RMS };
  } finally {
    void ctx.close();
  }
}

/**
 * Hold-free voice recording: start, then stop (or it stops itself after 30 s).
 * The recording is handed back as WAV; nothing is uploaded here.
 */
export function useVoiceRecorder(onRecorded: (result: { wav: Uint8Array; silent: boolean }) => void, onError: (message: string) => void) {
  const supported = useSyncExternalStore(noop, isSupported, () => false);
  const [state, setState] = useState<RecorderState>("idle");
  const [seconds, setSeconds] = useState(0);
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const cancelled = useRef(false);

  const cleanup = useCallback(() => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
  }, []);

  useEffect(() => () => {
    cancelled.current = true;
    if (recorder.current?.state === "recording") recorder.current.stop();
    cleanup();
  }, [cleanup]);

  const stop = useCallback(() => {
    if (recorder.current?.state === "recording") recorder.current.stop();
  }, []);

  const start = useCallback(async () => {
    if (state !== "idle") return;
    cancelled.current = false;
    let media: MediaStream;
    try {
      media = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
    } catch (err) {
      const denied = err instanceof DOMException && (err.name === "NotAllowedError" || err.name === "SecurityError");
      onError(denied ? "Microphone access is blocked. Allow it in your browser settings, or type your message." : "No microphone found. Please type your message.");
      return;
    }
    stream.current = media;
    const chunks: Blob[] = [];
    const rec = new MediaRecorder(media);
    recorder.current = rec;
    rec.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };
    rec.onstop = async () => {
      cleanup();
      if (cancelled.current) {
        setState("idle");
        return;
      }
      setState("processing");
      try {
        onRecorded(await toWav(new Blob(chunks, { type: rec.mimeType })));
      } catch {
        onError("Couldn't read that recording. Please try again or type your message.");
      } finally {
        setState("idle");
      }
    };
    rec.start(250);
    setSeconds(0);
    setState("recording");
    const began = Date.now();
    timer.current = setInterval(() => {
      const s = Math.floor((Date.now() - began) / 1000);
      setSeconds(s);
      if (s >= MAX_VOICE_SECONDS && rec.state === "recording") rec.stop();
    }, 250);
  }, [state, cleanup, onError, onRecorded]);

  const cancel = useCallback(() => {
    cancelled.current = true;
    if (recorder.current?.state === "recording") recorder.current.stop();
  }, []);

  return { supported, state, seconds, start, stop, cancel };
}
