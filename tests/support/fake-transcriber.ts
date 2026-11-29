/** SIMULATED speech-to-text for tests. Never used by the app. */
import { LlmError } from "@/server/integrations/ai/llm-provider";
import type { SpeechTranscriber } from "@/server/integrations/ai/transcriber";

export class SimulatedTranscriber implements SpeechTranscriber {
  readonly name = "simulated";
  readonly model = "simulated-stt";
  configured = true;
  /** What the next call returns, or an error kind to throw. */
  next: string | LlmError["kind"] = "Buy 1GB MTN data for 08031234567";
  calls: number[] = [];

  async transcribe(input: { wav: Uint8Array }): Promise<{ text: string }> {
    this.calls.push(input.wav.byteLength);
    if (["NOT_CONFIGURED", "RATE_LIMITED", "UNAVAILABLE", "AUTH", "BAD_REQUEST"].includes(this.next)) {
      throw new LlmError("simulated failure", this.next as LlmError["kind"]);
    }
    return { text: this.next };
  }
}
