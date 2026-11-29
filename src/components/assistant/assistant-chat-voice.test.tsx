// @vitest-environment jsdom
/** Voice flow in the chat with a SIMULATED recorder (jsdom has no microphone). */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { encodeWav } from "@/lib/voice/wav";
import { AssistantChat } from "./assistant-chat";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }) }));

let recorded: ((r: { wav: Uint8Array; silent: boolean }) => void) | null = null;
vi.mock("./use-voice-recorder", () => ({
  useVoiceRecorder: (onRecorded: (r: { wav: Uint8Array; silent: boolean }) => void) => {
    recorded = onRecorded;
    return { supported: true, state: "idle", seconds: 0, start: vi.fn(async () => {}), stop: vi.fn(), cancel: vi.fn() };
  },
}));

afterEach(() => vi.unstubAllGlobals());

const json = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { status: 200, headers: { "content-type": "application/json" } });

describe("AssistantChat voice flow", () => {
  it("puts the transcript in the box for review; only Send sends it, with the raw transcript", async () => {
    const fetchMock = vi.fn(async (url: string) =>
      url.endsWith("/assistant/transcribe")
        ? json({ text: "Buy 1GB MTN data for 08031234567" })
        : json({ conversationId: "11111111-1111-4111-8111-111111111111", message: { id: "a1", text: "Done." }, cards: [] }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<AssistantChat initialConversationId={null} initialMessages={[]} emailVerified voiceEnabled />);
    expect(screen.getByLabelText("Speak your message")).toBeTruthy();

    recorded!({ wav: encodeWav(new Float32Array(16_000), 16_000), silent: false });
    const box = screen.getByLabelText("Message the assistant") as HTMLTextAreaElement;
    await waitFor(() => expect(box.value).toBe("Buy 1GB MTN data for 08031234567"));
    expect(screen.getByText(/Check the words \(especially numbers\)/)).toBeTruthy();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/v1/assistant/transcribe");
    expect((init.headers as Record<string, string>)["content-type"]).toBe("audio/wav");
    expect(fetchMock).toHaveBeenCalledTimes(1); // nothing sent to the assistant yet

    await user.clear(box);
    await user.type(box, "Buy 1GB MTN data for 08031234568{Enter}");
    await screen.findByText("Done.");
    const body = JSON.parse(String((fetchMock.mock.calls[1] as unknown as [string, RequestInit])[1].body));
    // Editing to empty cleared the voice state; typing afresh is a typed message.
    expect(body).toEqual({ message: "Buy 1GB MTN data for 08031234568" });
  });

  it("sends the raw transcript alongside an edited message", async () => {
    const fetchMock = vi.fn(async (url: string) =>
      url.endsWith("/assistant/transcribe") ? json({ text: "Nawa ne kudina" }) : json({ conversationId: "11111111-1111-4111-8111-111111111111", message: { id: "a1", text: "₦0.00" }, cards: [] }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const user = userEvent.setup();
    render(<AssistantChat initialConversationId={null} initialMessages={[]} emailVerified voiceEnabled />);
    recorded!({ wav: encodeWav(new Float32Array(16_000), 16_000), silent: false });
    const box = screen.getByLabelText("Message the assistant") as HTMLTextAreaElement;
    await waitFor(() => expect(box.value).toBe("Nawa ne kudina"));
    await user.type(box, "?{Enter}");
    await screen.findByText("₦0.00");
    expect(JSON.parse(String((fetchMock.mock.calls[1] as unknown as [string, RequestInit])[1].body))).toEqual({ message: "Nawa ne kudina?", voiceTranscript: "Nawa ne kudina" });
  });

  it("doesn't upload silence", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    render(<AssistantChat initialConversationId={null} initialMessages={[]} emailVerified voiceEnabled />);
    recorded!({ wav: new Uint8Array(44), silent: true });
    expect(await screen.findByText(/didn't hear anything/)).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
