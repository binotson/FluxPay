import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import {
  LlmError,
  type LlmMessage,
  type LlmProvider,
  type LlmRequest,
  type LlmResponse,
  type LlmStop,
  type LlmToolCall,
} from "./llm-provider";

/**
 * Claude via the official Anthropic SDK (Messages API, our own agent loop
 * so the same loop serves every provider).
 *
 *  - Default model claude-opus-5-5 (override with AI_PROVIDER_MODEL).
 *  - Chat runs at effort "low" (short, tool-driven replies).
 *  - The frozen system prompt carries a cache breakpoint; tools render
 *    before it, so both are cached across turns.
 *  - Tool schemas are strict. tool_choice stays "auto" (forced choice
 *    returns 400 on current models).
 *  - Within a turn the assistant's content is replayed unchanged (thinking
 *    blocks are bound to the conversation). Across turns only text is sent,
 *    with no earlier thinking blocks, which keeps every request valid.
 *  - Server-side refusal fallback ("default") where the model supports it.
 */

export const DEFAULT_ANTHROPIC_MODEL = "claude-opus-5-5";
const MAX_TOKENS = 16_000;

/** USD per million tokens: input, output, cache read, cache write (5-minute). Estimates for ai_usage. */
const PRICES: Record<string, [number, number, number, number]> = {
  "claude-opus-5-5": [4, 20, 0.2, 5],
  "claude-sonnet-5-5": [2, 10, 0.1, 2.5],
  "claude-haiku-5-5": [0.1, 0.5, 0.01, 0.125],
  "claude-fable-5-2": [8, 40, 0.2, 10],
};

const EFFORT_MODELS = /^claude-(opus-5|opus-4-[678]|sonnet-5|fable-5|haiku-5)/;
const FALLBACK_MODELS = /^claude-(opus-5-5|opus-5|sonnet-5-5|fable-5-1|fable-5-2)$/;

export function estimateCostMicroUsd(model: string, u: { input: number; output: number; cacheRead: number; cacheWrite: number }): bigint {
  const p = PRICES[model];
  if (!p) return 0n;
  // USD per MTok == micro-USD per token.
  return BigInt(Math.round(u.input * p[0] + u.output * p[1] + u.cacheRead * p[2] + u.cacheWrite * p[3]));
}

function toAnthropicMessages(messages: LlmMessage[]): Anthropic.Beta.BetaMessageParam[] {
  const out: Anthropic.Beta.BetaMessageParam[] = [];
  for (const m of messages) {
    if (m.role === "user") {
      out.push({ role: "user", content: m.text });
    } else if (m.role === "assistant") {
      if (m.providerState) {
        // Same turn: replay the exact content (incl. thinking blocks).
        out.push({ role: "assistant", content: m.providerState as Anthropic.Beta.BetaContentBlockParam[] });
      } else {
        const content: Anthropic.Beta.BetaContentBlockParam[] = [];
        if (m.text) content.push({ type: "text", text: m.text });
        for (const c of m.toolCalls) content.push({ type: "tool_use", id: c.id, name: c.name, input: c.input as Record<string, unknown> });
        if (content.length) out.push({ role: "assistant", content });
      }
    } else {
      // All results for one assistant turn go back in a single user message.
      out.push({
        role: "user",
        content: m.results.map((r) => ({ type: "tool_result" as const, tool_use_id: r.callId, content: r.content, is_error: r.isError })),
      });
    }
  }
  return out;
}

function mapStop(reason: string | null | undefined): LlmStop {
  switch (reason) {
    case "end_turn":
    case "stop_sequence":
      return "end";
    case "tool_use":
      return "tool_use";
    case "max_tokens":
      return "max_tokens";
    case "refusal":
      return "refusal";
    default:
      return "other";
  }
}

export class AnthropicProvider implements LlmProvider {
  readonly name = "anthropic";
  readonly model: string;
  readonly configured: boolean;
  private readonly client: Anthropic | null;

  constructor(opts: { apiKey: string | undefined; model?: string; fetch?: typeof fetch }) {
    this.model = opts.model ?? DEFAULT_ANTHROPIC_MODEL;
    this.configured = Boolean(opts.apiKey);
    this.client = opts.apiKey
      ? new Anthropic({ apiKey: opts.apiKey, maxRetries: 2, timeout: 90_000, ...(opts.fetch ? { fetch: opts.fetch } : {}) })
      : null;
  }

  async complete(req: LlmRequest): Promise<LlmResponse> {
    if (!this.client) throw new LlmError("AI provider is not configured", "NOT_CONFIGURED");
    const useFallback = FALLBACK_MODELS.test(this.model);

    let response: Anthropic.Beta.BetaMessage;
    try {
      response = await this.client.beta.messages.create({
        model: this.model,
        max_tokens: MAX_TOKENS,
        ...(useFallback ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" } : {}),
        ...(EFFORT_MODELS.test(this.model) ? { output_config: { effort: "low" } } : {}),
        system: [{ type: "text", text: req.system, cache_control: { type: "ephemeral" } }],
        tools: req.tools.map((t) => ({
          name: t.name,
          description: t.description,
          input_schema: t.inputSchema as Anthropic.Beta.BetaTool.InputSchema,
          strict: true,
        })),
        messages: toAnthropicMessages(req.messages),
        ...(req.userRef ? { metadata: { user_id: req.userRef } } : {}),
      });
    } catch (err) {
      throw mapError(err);
    }

    const text = response.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
      .map((b) => b.text)
      .join("\n")
      .trim();
    const toolCalls: LlmToolCall[] = response.content
      .filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use")
      .map((b) => ({ id: b.id, name: b.name, input: b.input }));

    const u = response.usage;
    const usage = {
      inputTokens: u.input_tokens ?? 0,
      outputTokens: u.output_tokens ?? 0,
      cacheReadTokens: u.cache_read_input_tokens ?? 0,
      cacheWriteTokens: u.cache_creation_input_tokens ?? 0,
    };
    return {
      text,
      toolCalls,
      stop: mapStop(response.stop_reason),
      usage,
      model: response.model,
      providerState: response.content,
      costMicroUsd: estimateCostMicroUsd(response.model, {
        input: usage.inputTokens,
        output: usage.outputTokens,
        cacheRead: usage.cacheReadTokens,
        cacheWrite: usage.cacheWriteTokens,
      }),
    };
  }
}

/** Most specific first: retryable vs not. The SDK has already retried 408/409/429/5xx twice. */
function mapError(err: unknown): LlmError {
  if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
    return new LlmError("AI provider rejected the credentials", "AUTH");
  }
  if (err instanceof Anthropic.RateLimitError) return new LlmError("AI provider rate limit", "RATE_LIMITED");
  if (err instanceof Anthropic.BadRequestError || err instanceof Anthropic.NotFoundError || err instanceof Anthropic.UnprocessableEntityError) {
    return new LlmError(`AI request rejected: ${err.message.slice(0, 200)}`, "BAD_REQUEST");
  }
  if (err instanceof Anthropic.APIError) return new LlmError(`AI provider error (${err.status ?? "network"})`, "UNAVAILABLE");
  return new LlmError("AI provider unreachable", "UNAVAILABLE");
}
