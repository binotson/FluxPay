/**
 * AI adapters against SIMULATED HTTP (no network): the Anthropic adapter runs
 * the real official SDK with a mocked fetch, so the exact request it sends
 * and the response parsing are both checked.
 */
import { describe, expect, it, vi } from "vitest";
import { AnthropicProvider, estimateCostMicroUsd } from "./anthropic";
import type { LlmRequest } from "./llm-provider";
import { OpenAiCompatibleProvider } from "./openai-compatible";

const req: LlmRequest = {
  system: "SYSTEM PROMPT",
  tools: [{ name: "get_wallet_balance", description: "balance", inputSchema: { type: "object", properties: {}, required: [], additionalProperties: false } }],
  messages: [
    { role: "user", text: "earlier question" },
    { role: "assistant", text: "earlier answer", toolCalls: [] },
    { role: "user", text: "what's my balance?" },
    {
      role: "assistant",
      text: "",
      toolCalls: [{ id: "toolu_1", name: "get_wallet_balance", input: {} }],
      providerState: [
        { type: "thinking", thinking: "", signature: "sig-abc" },
        { type: "tool_use", id: "toolu_1", name: "get_wallet_balance", input: {} },
      ],
    },
    { role: "tool", results: [{ callId: "toolu_1", name: "get_wallet_balance", content: '{"balance":"₦100.00"}', isError: false }] },
  ],
  userRef: "0123456789abcdef0123456789abcdef",
};

function anthropicResponse(body: Record<string, unknown>, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "request-id": "req_test", ...headers } });
}

const okMessage = {
  id: "msg_1",
  type: "message",
  role: "assistant",
  model: "claude-opus-5-5",
  content: [
    { type: "thinking", thinking: "", signature: "sig-2" },
    { type: "text", text: "Your balance is ₦100.00." },
  ],
  stop_reason: "end_turn",
  stop_sequence: null,
  usage: { input_tokens: 1000, output_tokens: 50, cache_read_input_tokens: 4000, cache_creation_input_tokens: 0 },
};

describe("Anthropic adapter (official SDK)", () => {
  it("sends the documented request shape", async () => {
    const fetchMock = vi.fn(async () => anthropicResponse(okMessage));
    const p = new AnthropicProvider({ apiKey: "sk-ant-test-simulated", fetch: fetchMock as unknown as typeof fetch });
    const res = await p.complete(req);

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(String(url)).toMatch(/\/v1\/messages/);
    const headers = new Headers(init.headers);
    // SDK 1.x sends the key as a bearer token and pins API version 2026-10-21.
    expect(headers.get("authorization")).toBe("Bearer sk-ant-test-simulated");
    expect(headers.get("anthropic-version")).toBe("2026-10-21");
    expect(headers.get("anthropic-beta")).toContain("server-side-fallback-2026-07-01");

    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({
      model: "claude-opus-5-5",
      max_tokens: 16000,
      fallbacks: "default",
      output_config: { effort: "low" },
      system: [{ type: "text", text: "SYSTEM PROMPT", cache_control: { type: "ephemeral" } }],
      metadata: { user_id: "0123456789abcdef0123456789abcdef" },
    });
    expect(body.thinking).toBeUndefined(); // adaptive by default; disabling 400s on Opus 5.5
    expect(body.tool_choice).toBeUndefined(); // auto; forced choice 400s
    expect(body.tools[0]).toMatchObject({ name: "get_wallet_balance", strict: true, input_schema: { additionalProperties: false } });

    // Earlier turns as text; the current turn's assistant content replayed unchanged; results in one user message.
    expect(body.messages).toEqual([
      { role: "user", content: "earlier question" },
      { role: "assistant", content: [{ type: "text", text: "earlier answer" }] },
      { role: "user", content: "what's my balance?" },
      {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "", signature: "sig-abc" },
          { type: "tool_use", id: "toolu_1", name: "get_wallet_balance", input: {} },
        ],
      },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: '{"balance":"₦100.00"}', is_error: false }] },
    ]);

    expect(res).toMatchObject({ text: "Your balance is ₦100.00.", toolCalls: [], stop: "end", model: "claude-opus-5-5" });
    expect(res.usage).toEqual({ inputTokens: 1000, outputTokens: 50, cacheReadTokens: 4000, cacheWriteTokens: 0 });
    // 1000×$4 + 50×$20 + 4000×$0.20 per MTok = 4000 + 1000 + 800 micro-USD
    expect(res.costMicroUsd).toBe(5_800n);
  });

  it("parses tool calls and refusals", async () => {
    const toolMsg = { ...okMessage, content: [{ type: "tool_use", id: "toolu_9", name: "search_products", input: { serviceType: "DATA" } }], stop_reason: "tool_use" };
    let p = new AnthropicProvider({ apiKey: "k", fetch: (async () => anthropicResponse(toolMsg)) as unknown as typeof fetch });
    expect(await p.complete(req)).toMatchObject({ stop: "tool_use", toolCalls: [{ id: "toolu_9", name: "search_products", input: { serviceType: "DATA" } }] });

    const refusal = { ...okMessage, content: [], stop_reason: "refusal", stop_details: { type: "refusal", category: null, explanation: null } };
    p = new AnthropicProvider({ apiKey: "k", fetch: (async () => anthropicResponse(refusal)) as unknown as typeof fetch });
    expect((await p.complete(req)).stop).toBe("refusal");
  });

  it("omits model-specific parameters on models that don't take them", async () => {
    const fetchMock = vi.fn(async () => anthropicResponse({ ...okMessage, model: "claude-haiku-4-5" }));
    const p = new AnthropicProvider({ apiKey: "k", model: "claude-haiku-4-5", fetch: fetchMock as unknown as typeof fetch });
    await p.complete(req);
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.fallbacks).toBeUndefined();
    expect(body.output_config).toBeUndefined();
  });

  it.each([
    [401, "AUTH"],
    [400, "BAD_REQUEST"],
    [429, "RATE_LIMITED"],
    [529, "UNAVAILABLE"],
  ])("maps HTTP %i to %s (after the SDK's own retries)", async (status, kind) => {
    const err = { type: "error", error: { type: "x", message: "simulated" } };
    const p = new AnthropicProvider({
      apiKey: "k",
      fetch: (async () => anthropicResponse(err, status, { "retry-after-ms": "0", "x-should-retry": "true" })) as unknown as typeof fetch,
    });
    await expect(p.complete(req)).rejects.toMatchObject({ kind });
  });

  it("reports unconfigured without calling anything", async () => {
    const p = new AnthropicProvider({ apiKey: undefined });
    expect(p.configured).toBe(false);
    await expect(p.complete(req)).rejects.toMatchObject({ kind: "NOT_CONFIGURED" });
  });

  it("estimates cost only for known models", () => {
    expect(estimateCostMicroUsd("claude-sonnet-5-5", { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 })).toBe(2_000_000n);
    expect(estimateCostMicroUsd("some-other-model", { input: 1_000, output: 1_000, cacheRead: 0, cacheWrite: 0 })).toBe(0n);
  });
});

describe("OpenAI-compatible adapter (free development tiers)", () => {
  it("maps messages, tools and tool calls", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          model: "gemini-2.5-flash",
          choices: [{ finish_reason: "tool_calls", message: { content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "get_wallet_balance", arguments: "{}" } }] } }],
          usage: { prompt_tokens: 300, completion_tokens: 10 },
        }),
        { status: 200 },
      ),
    );
    const p = new OpenAiCompatibleProvider({ apiKey: "free-key", baseUrl: "https://example.invalid/v1beta/openai/", model: "gemini-2.5-flash", fetchImpl: fetchMock as unknown as typeof fetch });
    const res = await p.complete(req);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://example.invalid/v1beta/openai/chat/completions");
    const body = JSON.parse(String(init.body));
    expect(body.messages[0]).toEqual({ role: "system", content: "SYSTEM PROMPT" });
    expect(body.messages.at(-1)).toEqual({ role: "tool", tool_call_id: "toolu_1", content: '{"balance":"₦100.00"}' });
    expect(body.tools[0]).toMatchObject({ type: "function", function: { name: "get_wallet_balance" } });
    expect(res).toMatchObject({ stop: "tool_use", toolCalls: [{ id: "c1", name: "get_wallet_balance", input: {} }], costMicroUsd: 0n });
    expect(res.usage.inputTokens).toBe(300);
  });

  it("echoes the provider's tool-call message unchanged within a turn (Gemini 3 thought_signature)", async () => {
    const raw = {
      role: "assistant",
      tool_calls: [{ id: "c1", type: "function", function: { name: "get_wallet_balance", arguments: "{}" }, extra_content: { google: { thought_signature: "SIG123" } } }],
    };
    const bodies: Record<string, unknown>[] = [];
    const answers = [
      { choices: [{ finish_reason: "tool_calls", message: raw }] },
      { choices: [{ finish_reason: "stop", message: { content: "₦100.00" } }] },
    ];
    const fetchImpl = (async (_u: string, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify(answers.shift()), { status: 200 });
    }) as unknown as typeof fetch;
    const p = new OpenAiCompatibleProvider({ apiKey: "k", baseUrl: "https://x.invalid", model: "m", fetchImpl });
    const first = await p.complete({ system: "S", tools: req.tools, messages: [{ role: "user", text: "balance?" }] });
    expect(first.providerState).toEqual(raw);
    await p.complete({
      system: "S",
      tools: req.tools,
      messages: [
        { role: "user", text: "balance?" },
        { role: "assistant", text: first.text, toolCalls: first.toolCalls, providerState: first.providerState },
        { role: "tool", results: [{ callId: "c1", name: "get_wallet_balance", content: "{}", isError: false }] },
      ],
    });
    const sent = (bodies[1]!.messages as Record<string, unknown>[])[2];
    expect(sent).toEqual(raw); // thought_signature preserved
  });

  it("retries briefly on 503/429 (free-tier load) and then succeeds or gives up", async () => {
    const sleeps: number[] = [];
    const sleep = async (ms: number) => void sleeps.push(ms);
    const answers = [503, 429, 200];
    const fetchImpl = vi.fn(async () => {
      const status = answers.shift()!;
      return status === 200
        ? new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: "OK" } }] }), { status })
        : new Response(JSON.stringify([{ error: { code: status, message: "high demand" } }]), { status, headers: status === 429 ? { "retry-after": "2" } : {} });
    });
    const p = new OpenAiCompatibleProvider({ apiKey: "k", baseUrl: "https://x.invalid", model: "m", fetchImpl: fetchImpl as unknown as typeof fetch, sleep });
    expect((await p.complete(req)).text).toBe("OK");
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(sleeps).toEqual([1000, 2000]); // backoff, then Retry-After

    const always503 = new OpenAiCompatibleProvider({
      apiKey: "k",
      baseUrl: "https://x.invalid",
      model: "m",
      sleep,
      fetchImpl: (async () => new Response("[]", { status: 503 })) as unknown as typeof fetch,
    });
    await expect(always503.complete(req)).rejects.toMatchObject({ kind: "UNAVAILABLE" });
  });

  it("maps errors and malformed arguments safely", async () => {
    const mk = (status: number, body: unknown) =>
      new OpenAiCompatibleProvider({ apiKey: "k", baseUrl: "https://x.invalid", model: "m", sleep: async () => {}, fetchImpl: (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch });
    await expect(mk(401, {}).complete(req)).rejects.toMatchObject({ kind: "AUTH" });
    await expect(mk(429, {}).complete(req)).rejects.toMatchObject({ kind: "RATE_LIMITED" });
    await expect(mk(503, {}).complete(req)).rejects.toMatchObject({ kind: "UNAVAILABLE" });
    const bad = await mk(200, { choices: [{ message: { tool_calls: [{ id: "c", function: { name: "x", arguments: "{not json" } }] } }] }).complete(req);
    expect(bad.toolCalls[0]!.input).toEqual({ __invalid_json: true });
  });
});
