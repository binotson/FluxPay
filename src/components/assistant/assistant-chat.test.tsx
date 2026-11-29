// @vitest-environment jsdom
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AssistantChat } from "./assistant-chat";

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), refresh: vi.fn(), push: vi.fn() }) }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const card = (expiresInMs: number) => ({
  confirmationId: "11111111-1111-4111-8111-111111111111",
  token: "T".repeat(43),
  orderId: "22222222-2222-4222-8222-222222222222",
  reference: "FXP-20261129-ABC123",
  serviceType: "DATA",
  productName: "MTN 1GB 30 days",
  provider: "MTN",
  destination: "+2348031234567",
  verifiedCustomerName: null,
  amountKobo: "55000",
  expiresAt: new Date(Date.now() + expiresInMs).toISOString(),
});

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(status < 400 ? { ok: true, data } : { ok: false, error: data }), { status });
}

describe("AssistantChat", () => {
  it("sends a message, shows the reply and a card, and pays only when the user taps Pay", async () => {
    const user = userEvent.setup();
    const calls: { url: string; body: unknown }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push({ url, body: init.body ? JSON.parse(String(init.body)) : null });
        if (url.endsWith("/assistant/messages")) {
          return json({ conversationId: "33333333-3333-4333-8333-333333333333", message: { id: "m1", text: "Please tap Pay to confirm." }, cards: [card(5 * 60_000)] });
        }
        return json({ id: card(0).orderId, status: "SUCCESSFUL" });
      }),
    );

    render(<AssistantChat initialConversationId={null} initialMessages={[]} emailVerified />);
    await user.type(screen.getByLabelText("Message the assistant"), "1GB MTN for 08031234567{Enter}");

    expect(await screen.findByText("Please tap Pay to confirm.")).toBeInTheDocument();
    expect(screen.getByTestId("confirmation-card")).toHaveTextContent("MTN 1GB 30 days");
    expect(calls).toHaveLength(1); // nothing paid yet

    await user.click(screen.getByRole("button", { name: "Pay ₦550.00" }));
    await waitFor(() => expect(screen.getByRole("link", { name: "View order" })).toBeInTheDocument());
    expect(calls[1]).toEqual({ url: `/api/v1/assistant/confirmations/${card(0).confirmationId}/approve`, body: { token: "T".repeat(43) } });
  });

  it("disables Pay once the price expires, and needs a verified email", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ conversationId: "c", message: { id: "m", text: "Card" }, cards: [card(-1000)] })));
    const user = userEvent.setup();
    const { unmount } = render(<AssistantChat initialConversationId={null} initialMessages={[]} emailVerified />);
    await user.type(screen.getByLabelText("Message the assistant"), "x{Enter}");
    expect(await screen.findByRole("button", { name: /Pay/ })).toBeDisabled();
    unmount();

    vi.stubGlobal("fetch", vi.fn(async () => json({ conversationId: "c", message: { id: "m", text: "Card" }, cards: [card(60_000)] })));
    render(<AssistantChat initialConversationId={null} initialMessages={[]} emailVerified={false} />);
    await user.type(screen.getByLabelText("Message the assistant"), "x{Enter}");
    expect(await screen.findByRole("button", { name: /Pay/ })).toBeDisabled();
    expect(screen.getByRole("link", { name: "Verify your email" })).toBeInTheDocument();
  });

  it("offers starter suggestions in English and Hausa", () => {
    render(<AssistantChat initialConversationId={null} initialMessages={[]} emailVerified />);
    expect(screen.getByRole("button", { name: "What's my wallet balance?" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Saya min/ })).toBeInTheDocument();
  });
});

describe("AssistantChat conversation URL", () => {
  it("records the conversation in the URL without a router navigation, so a second message isn't lost", async () => {
    const replaceState = vi.spyOn(window.history, "replaceState");
    let call = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        call += 1;
        const body = { ok: true, data: { conversationId: "11111111-1111-4111-8111-111111111111", message: { id: `a${call}`, text: `reply ${call}` }, cards: [] } };
        return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
      }),
    );
    const user = userEvent.setup();
    render(<AssistantChat initialConversationId={null} initialMessages={[]} emailVerified />);
    await user.type(screen.getByLabelText("Message the assistant"), "first{Enter}");
    await screen.findByText("reply 1");
    expect(replaceState).toHaveBeenCalledWith(null, "", "/assistant?c=11111111-1111-4111-8111-111111111111");
    await user.type(screen.getByLabelText("Message the assistant"), "second{Enter}");
    await screen.findByText("reply 2");
    expect(screen.getByText("first")).toBeTruthy();
    expect(screen.getByText("second")).toBeTruthy();
    const sent = JSON.parse(String((vi.mocked(fetch).mock.calls[1]![1] as RequestInit).body));
    expect(sent.conversationId).toBe("11111111-1111-4111-8111-111111111111");
    vi.unstubAllGlobals();
    replaceState.mockRestore();
  });
});

describe("AssistantChat voice input (simulated recorder)", () => {
  it("hides the microphone when voice isn't configured", () => {
    render(<AssistantChat initialConversationId={null} initialMessages={[]} emailVerified />);
    expect(screen.queryByLabelText("Speak your message")).toBeNull();
  });
});
