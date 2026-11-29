// @vitest-environment jsdom
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FundWalletButton, parseNairaInput, validateFundingAmount } from "./fund-wallet";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("amount parsing", () => {
  it("turns whole naira into kobo and rejects everything else", () => {
    expect(parseNairaInput("2000")).toBe(200_000n);
    expect(parseNairaInput("₦2,500")).toBe(250_000n);
    expect(parseNairaInput(" 100 ")).toBe(10_000n);
    for (const bad of ["", "12.50", "-5", "1e3", "abc", "1234567890"]) expect(parseNairaInput(bad)).toBeNull();
  });

  it("enforces the funding limits", () => {
    expect(validateFundingAmount(null)).toMatch(/whole naira/);
    expect(validateFundingAmount(9_900n)).toMatch(/minimum is ₦100/);
    expect(validateFundingAmount(50_000_100n)).toMatch(/maximum is ₦500,000/);
    expect(validateFundingAmount(10_000n)).toBeNull();
  });
});

describe("FundWalletButton", () => {
  it.each([
    ["not_configured", /coming soon/i],
    ["email_unverified", /verify your email/i],
    ["wallet_inactive", /not active/i],
  ] as const)("explains why funding is unavailable (%s)", (availability, note) => {
    render(<FundWalletButton availability={availability} />);
    const button = screen.getByRole("button", { name: /fund wallet/i });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription(note);
  });

  it("starts a payment with a kobo string and goes to the gateway checkout", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({ ok: true, data: { reference: "FXP-FUND-20261129-AAAAAAAAAA", amountKobo: "500000", authorizationUrl: "https://checkout.paystack.com/x" } }),
        { status: 201 },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });

    render(<FundWalletButton availability="available" />);
    await user.click(screen.getByRole("button", { name: /fund wallet/i }));
    expect(screen.getByRole("dialog", { name: /fund your wallet/i })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "₦5,000" }));
    expect(screen.getByLabelText("Amount (₦)")).toHaveValue("5000");
    await user.click(screen.getByRole("button", { name: "Pay ₦5,000.00" }));

    await waitFor(() => expect(assign).toHaveBeenCalledWith("https://checkout.paystack.com/x"));
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/v1/payments/funding");
    expect(JSON.parse(init.body as string)).toEqual({ amountKobo: "500000" });
  });

  it("validates before calling the server and shows server errors", async () => {
    const user = userEvent.setup();
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ ok: false, error: { code: "RATE_LIMITED", message: "Too many requests. Please wait and try again." } }), {
        status: 429,
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    render(<FundWalletButton availability="available" />);
    await user.click(screen.getByRole("button", { name: /fund wallet/i }));
    const input = screen.getByLabelText("Amount (₦)");

    await user.type(input, "50");
    expect(screen.getByText(/minimum is ₦100/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(fetchMock).not.toHaveBeenCalled();

    await user.clear(input);
    await user.type(input, "1000");
    await user.click(screen.getByRole("button", { name: /pay ₦1,000\.00/i }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Too many requests");
  });
});
