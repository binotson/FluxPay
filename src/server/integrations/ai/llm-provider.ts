/**
 * Provider-neutral chat model interface. The assistant's agent loop
 * (src/server/services/assistant) is written once against this; adapters
 * translate to each vendor (Anthropic via its official SDK; any
 * OpenAI-compatible endpoint for free development tiers).
 */

export interface LlmToolSpec {
  name: string;
  description: string;
  /** JSON Schema (object, additionalProperties: false). */
  inputSchema: Record<string, unknown>;
}

export interface LlmToolCall {
  id: string;
  name: string;
  /** Parsed JSON arguments; validated by the caller before use. */
  input: unknown;
}

export type LlmMessage =
  | { role: "user"; text: string }
  | {
      role: "assistant";
      text: string;
      toolCalls: LlmToolCall[];
      /**
       * The provider's raw assistant content, replayed unchanged within the
       * same turn (Anthropic thinking blocks must not be edited). Never
       * persisted across turns.
       */
      providerState?: unknown;
    }
  | { role: "tool"; results: { callId: string; name: string; content: string; isError: boolean }[] };

export interface LlmRequest {
  /** Frozen across requests: no per-user or per-request values (keeps the cache warm). */
  system: string;
  tools: LlmToolSpec[];
  messages: LlmMessage[];
  /** Opaque end-user id for abuse monitoring (a hash, never PII). */
  userRef?: string;
}

export type LlmStop = "end" | "tool_use" | "max_tokens" | "refusal" | "other";

export interface LlmUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export interface LlmResponse {
  text: string;
  toolCalls: LlmToolCall[];
  stop: LlmStop;
  usage: LlmUsage;
  /** The model that actually answered (may differ after a server-side fallback). */
  model: string;
  providerState?: unknown;
  /** Estimated cost in micro-USD (integer). 0 when unknown/free. */
  costMicroUsd: bigint;
}

export class LlmError extends Error {
  constructor(
    message: string,
    public readonly kind: "NOT_CONFIGURED" | "RATE_LIMITED" | "UNAVAILABLE" | "AUTH" | "BAD_REQUEST",
  ) {
    super(message);
    this.name = "LlmError";
  }
}

export interface LlmProvider {
  /** e.g. "anthropic", "openai_compatible" */
  readonly name: string;
  readonly model: string;
  readonly configured: boolean;
  complete(req: LlmRequest): Promise<LlmResponse>;
}
