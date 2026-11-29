/**
 * SIMULATED language model for tests: a script decides each response from
 * the request it receives. Records every request so tests can check exactly
 * what the model was shown.
 */
import type { LlmProvider, LlmRequest, LlmResponse, LlmToolCall } from "@/server/integrations/ai/llm-provider";

export type Script = (req: LlmRequest, call: number) => Partial<LlmResponse> | Error;

export class FakeLlmProvider implements LlmProvider {
  readonly name = "fake";
  readonly model = "fake-model";
  configured = true;
  requests: LlmRequest[] = [];
  script: Script = () => ({ text: "Hello! How can I help?" });

  async complete(req: LlmRequest): Promise<LlmResponse> {
    // Deep copy: later pushes to the caller's array must not change history.
    this.requests.push(structuredClone(req));
    const r = this.script(req, this.requests.length - 1);
    if (r instanceof Error) throw r;
    const toolCalls = r.toolCalls ?? [];
    return {
      text: r.text ?? "",
      toolCalls,
      stop: r.stop ?? (toolCalls.length ? "tool_use" : "end"),
      usage: r.usage ?? { inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 },
      model: "fake-model",
      providerState: r.providerState,
      costMicroUsd: r.costMicroUsd ?? 12n,
    };
  }
}

let id = 0;
export function call(name: string, input: Record<string, unknown>): LlmToolCall {
  id += 1;
  return { id: `call_${id}`, name, input };
}

/** The tool results the model received in its latest request. */
export function lastToolResults(req: LlmRequest) {
  const last = [...req.messages].reverse().find((m) => m.role === "tool");
  return last && last.role === "tool" ? last.results : [];
}
