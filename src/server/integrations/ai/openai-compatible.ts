import "server-only";
import { LlmError, type LlmMessage, type LlmProvider, type LlmRequest, type LlmResponse, type LlmToolCall } from "./llm-provider";

/**
 * Any OpenAI-compatible Chat Completions endpoint (e.g. Google Gemini's
 * OpenAI endpoint or Groq), used for FREE development tiers. Free tiers may
 * use prompts for training, so the environment refuses them in production
 * (AI_PROVIDER_TIER must be "paid") and they must only see test data.
 */

type Json = Record<string, unknown>;
const TIMEOUT_MS = 60_000;
/** Free tiers often answer 503 "high demand" / 429 briefly: retry a little, then give up. */
const RETRIES = 2;
const BASE_BACKOFF_MS = 1_000;
const MAX_RETRY_AFTER_MS = 5_000;

function backoffMs(attempt: number, retryAfter: string | null): number {
  const seconds = retryAfter ? Number(retryAfter) : NaN;
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, MAX_RETRY_AFTER_MS);
  return BASE_BACKOFF_MS * 3 ** attempt; // 1 s, 3 s
}

function toChatMessages(system: string, messages: LlmMessage[]): Json[] {
  const out: Json[] = [{ role: "system", content: system }];
  for (const m of messages) {
    if (m.role === "user") out.push({ role: "user", content: m.text });
    else if (m.role === "assistant" && m.providerState && typeof m.providerState === "object") {
      // Same turn: echo the provider's assistant message unchanged. Gemini 3 attaches
      // a thought_signature (extra_content.google) to each tool call and rejects the
      // follow-up request with 400 if it is missing.
      out.push(m.providerState as Json);
    } else if (m.role === "assistant") {
      out.push({
        role: "assistant",
        content: m.text || null,
        ...(m.toolCalls.length
          ? { tool_calls: m.toolCalls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.input ?? {}) } })) }
          : {}),
      });
    } else {
      for (const r of m.results) out.push({ role: "tool", tool_call_id: r.callId, content: r.isError ? `ERROR: ${r.content}` : r.content });
    }
  }
  return out;
}

export class OpenAiCompatibleProvider implements LlmProvider {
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

  async complete(req: LlmRequest): Promise<LlmResponse> {
    if (!this.configured) throw new LlmError("AI provider is not configured", "NOT_CONFIGURED");
    const sleep = this.opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    let res: Response | undefined;
    for (let attempt = 0; ; attempt++) {
      res = await this.send(req);
      if ((res.status === 429 || res.status === 503) && attempt < RETRIES) {
        await sleep(backoffMs(attempt, res.headers.get("retry-after")));
        continue;
      }
      break;
    }
    return this.parse(res);
  }

  private async send(req: LlmRequest): Promise<Response> {
    try {
      return await (this.opts.fetchImpl ?? fetch)(`${this.opts.baseUrl!.replace(/\/+$/, "")}/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${this.opts.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          model: this.opts.model,
          messages: toChatMessages(req.system, req.messages),
          tools: req.tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.inputSchema } })),
          tool_choice: "auto",
          max_tokens: 4096,
        }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new LlmError("AI provider unreachable", "UNAVAILABLE");
    }
  }

  private async parse(res: Response): Promise<LlmResponse> {
    if (res.status === 401 || res.status === 403) throw new LlmError("AI provider rejected the credentials", "AUTH");
    if (res.status === 429) throw new LlmError("AI provider rate limit", "RATE_LIMITED");
    if (res.status >= 500) throw new LlmError(`AI provider error (${res.status})`, "UNAVAILABLE");
    let json: Json;
    try {
      json = (await res.json()) as Json;
    } catch {
      throw new LlmError("AI provider returned an unreadable response", "UNAVAILABLE");
    }
    if (!res.ok) throw new LlmError(`AI request rejected (${res.status})`, "BAD_REQUEST");

    const choice = ((json.choices as Json[] | undefined) ?? [])[0] ?? {};
    const message = (choice.message ?? {}) as Json;
    const toolCalls: LlmToolCall[] = ((message.tool_calls as Json[] | undefined) ?? []).map((c, i) => {
      const fn = (c.function ?? {}) as Json;
      let input: unknown = {};
      try {
        input = JSON.parse(String(fn.arguments ?? "{}"));
      } catch {
        input = { __invalid_json: true };
      }
      return { id: String(c.id ?? `call_${i}`), name: String(fn.name ?? ""), input };
    });
    const finish = String(choice.finish_reason ?? "");
    const usage = (json.usage ?? {}) as Json;
    return {
      text: typeof message.content === "string" ? message.content.trim() : "",
      toolCalls,
      stop: toolCalls.length ? "tool_use" : finish === "length" ? "max_tokens" : finish === "content_filter" ? "refusal" : "end",
      usage: {
        inputTokens: Number(usage.prompt_tokens ?? 0),
        outputTokens: Number(usage.completion_tokens ?? 0),
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
      model: String(json.model ?? this.model),
      // Replayed unchanged within the turn (see toChatMessages).
      providerState: toolCalls.length ? { ...message, role: "assistant" } : undefined,
      costMicroUsd: 0n, // free tier
    };
  }
}
