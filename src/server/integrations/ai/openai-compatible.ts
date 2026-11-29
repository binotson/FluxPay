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

function toChatMessages(system: string, messages: LlmMessage[]): Json[] {
  const out: Json[] = [{ role: "system", content: system }];
  for (const m of messages) {
    if (m.role === "user") out.push({ role: "user", content: m.text });
    else if (m.role === "assistant") {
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
    private readonly opts: { apiKey: string | undefined; baseUrl: string | undefined; model: string | undefined; fetchImpl?: typeof fetch },
  ) {
    this.configured = Boolean(opts.apiKey && opts.baseUrl && opts.model);
  }

  get model(): string {
    return this.opts.model ?? "unset";
  }

  async complete(req: LlmRequest): Promise<LlmResponse> {
    if (!this.configured) throw new LlmError("AI provider is not configured", "NOT_CONFIGURED");
    let res: Response;
    try {
      res = await (this.opts.fetchImpl ?? fetch)(`${this.opts.baseUrl!.replace(/\/+$/, "")}/chat/completions`, {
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
      costMicroUsd: 0n, // free tier
    };
  }
}
