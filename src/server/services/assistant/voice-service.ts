import "server-only";
import { and, count, eq, gte } from "drizzle-orm";
import { getEnv } from "@/server/config/env";
import type { Deps } from "@/server/container";
import { aiUsage } from "@/server/db/schema";
import { ApiError } from "@/server/http/response";
import { LlmError } from "@/server/integrations/ai/llm-provider";
import { inspectWav, MAX_AUDIO_SECONDS, MAX_WAV_BYTES } from "@/server/integrations/ai/transcriber";
import { logger } from "@/server/observability/logger";
import { consumeRateLimit } from "@/server/security/rate-limit";

export type VoiceDeps = Pick<Deps, "db" | "transcriber" | "now">;

/**
 * Turn a short voice note into text for the user to review. Nothing is sent to
 * the assistant and nothing is bought here: the transcript goes back to the
 * user's message box. The audio is not stored or logged.
 */
export async function transcribeVoice(d: VoiceDeps, input: { userId: string; wav: Uint8Array }): Promise<{ text: string }> {
  if (!d.transcriber.configured) throw new ApiError(503, "SERVICE_UNAVAILABLE", "Voice input is not available. Please type your message.");
  if (input.wav.byteLength > MAX_WAV_BYTES) throw new ApiError(413, "PAYLOAD_TOO_LARGE", `Keep voice notes under ${MAX_AUDIO_SECONDS} seconds.`);
  const info = inspectWav(input.wav);
  if (!info) throw new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", "Send the recording as 16-bit PCM WAV.");
  if (info.seconds > MAX_AUDIO_SECONDS + 1) throw new ApiError(413, "PAYLOAD_TOO_LARGE", `Keep voice notes under ${MAX_AUDIO_SECONDS} seconds.`);
  if (info.seconds < 0.3) throw new ApiError(400, "VALIDATION_FAILED", "That recording was too short. Hold the microphone and speak.");

  const now = d.now();
  await consumeRateLimit(d.db, { key: `assistant.voice:${input.userId}`, limit: 20, windowSeconds: 600, now });
  const [daily] = await d.db
    .select({ n: count() })
    .from(aiUsage)
    .where(and(eq(aiUsage.userId, input.userId), eq(aiUsage.kind, "stt"), gte(aiUsage.createdAt, new Date(now.getTime() - 86_400_000))));
  if (Number(daily?.n ?? 0) >= getEnv().AI_DAILY_MESSAGE_LIMIT) {
    throw new ApiError(429, "RATE_LIMITED", "You've reached today's voice limit. You can still type your message.");
  }

  const started = Date.now();
  const audioSeconds = Math.ceil(info.seconds);
  try {
    const { text } = await d.transcriber.transcribe({ wav: input.wav });
    await d.db.insert(aiUsage).values({
      userId: input.userId,
      kind: "stt",
      provider: d.transcriber.name,
      model: d.transcriber.model,
      audioSeconds,
      latencyMs: Date.now() - started,
      success: true,
    });
    return { text };
  } catch (err) {
    if (!(err instanceof LlmError)) throw err;
    await d.db.insert(aiUsage).values({
      userId: input.userId,
      kind: "stt",
      provider: d.transcriber.name,
      model: d.transcriber.model,
      audioSeconds,
      latencyMs: Date.now() - started,
      success: false,
      errorCode: err.kind,
    });
    logger.warn("voice transcription failed", { kind: err.kind });
    throw new ApiError(503, "SERVICE_UNAVAILABLE", "Couldn't understand the recording right now. Please try again or type your message.");
  }
}
