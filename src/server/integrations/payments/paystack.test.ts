/**
 * Paystack adapter against SIMULATED HTTP responses shaped like Paystack's
 * documented API (https://paystack.com/docs/api/transaction/). No network.
 */
import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { GatewayError } from "./payment-provider";
import { PaystackProvider } from "./paystack";

const SECRET = "sk_test_simulated_only_1111111111111111";

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function provider(handler: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const fetchMock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => handler(String(url), init ?? {}));
  return { p: new PaystackProvider(SECRET, fetchMock as unknown as typeof fetch), fetchMock };
}

const verifiedSuccess = {
  status: true,
  message: "Verification successful",
  data: {
    id: 4099260516,
    domain: "test",
    status: "success",
    reference: "FXP-FUND-20261129-ABCDEFGHJK",
    amount: 250000,
    gateway_response: "Successful",
    paid_at: "2026-11-29T10:01:02.000Z",
    channel: "card",
    currency: "NGN",
    fees: 3750,
    authorization: { authorization_code: "AUTH_secret", bin: "408408", last4: "4081", signature: "SIG_x" },
    customer: { id: 1, email: "someone@example.invalid", customer_code: "CUS_x" },
  },
};

describe("configuration", () => {
  it("knows test from live keys and reports when unconfigured", async () => {
    expect(new PaystackProvider("sk_test_x").environment).toBe("TEST");
    expect(new PaystackProvider("sk_live_x").environment).toBe("LIVE");
    const none = new PaystackProvider(undefined);
    expect(none.configured).toBe(false);
    await expect(none.verify("FXP-FUND-20261129-ABCDEFGHJK")).rejects.toMatchObject({ kind: "NOT_CONFIGURED" });
  });
});

describe("initialize", () => {
  it("sends an integer kobo amount, our reference and the callback, authenticated with the secret key", async () => {
    const { p, fetchMock } = provider(() =>
      jsonResponse(200, {
        status: true,
        message: "Authorization URL created",
        data: { authorization_url: "https://checkout.paystack.com/abc123", access_code: "abc123", reference: "R" },
      }),
    );
    const out = await p.initialize({
      reference: "FXP-FUND-20261129-ABCDEFGHJK",
      amountKobo: 250_000n,
      currency: "NGN",
      email: "someone@example.invalid",
      callbackUrl: "https://app.example.invalid/wallet/funding/complete",
      metadata: { purpose: "wallet_funding" },
    });
    expect(out).toEqual({ authorizationUrl: "https://checkout.paystack.com/abc123", accessCode: "abc123" });

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://api.paystack.co/transaction/initialize");
    expect(init!.method).toBe("POST");
    expect((init!.headers as Record<string, string>).authorization).toBe(`Bearer ${SECRET}`);
    const sent = JSON.parse(init!.body as string);
    expect(sent).toEqual({
      email: "someone@example.invalid",
      amount: 250000,
      currency: "NGN",
      reference: "FXP-FUND-20261129-ABCDEFGHJK",
      callback_url: "https://app.example.invalid/wallet/funding/complete",
      metadata: { purpose: "wallet_funding" },
    });
    expect(Number.isInteger(sent.amount)).toBe(true);
  });

  it("refuses a non-https checkout URL", async () => {
    const { p } = provider(() => jsonResponse(200, { status: true, data: { authorization_url: "http://evil.example" } }));
    await expect(
      p.initialize({ reference: "R", amountKobo: 100n, currency: "NGN", email: "a@b.invalid", callbackUrl: "x", metadata: {} }),
    ).rejects.toBeInstanceOf(GatewayError);
  });
});

describe("verify", () => {
  it("maps a successful transaction, keeping amounts in kobo", async () => {
    const { p, fetchMock } = provider(() => jsonResponse(200, verifiedSuccess));
    const v = await p.verify("FXP-FUND-20261129-ABCDEFGHJK");
    expect(fetchMock.mock.calls[0]![0]).toBe("https://api.paystack.co/transaction/verify/FXP-FUND-20261129-ABCDEFGHJK");
    expect(v).toMatchObject({
      reference: "FXP-FUND-20261129-ABCDEFGHJK",
      status: "SUCCESSFUL",
      amountKobo: 250_000n,
      currency: "NGN",
      providerTransactionId: "4099260516",
      feeKobo: 3_750n,
      channel: "card",
      gatewayMessage: "Successful",
    });
    expect(v.paidAt?.toISOString()).toBe("2026-11-29T10:01:02.000Z");
  });

  it("never keeps card, authorization or customer details in the stored copy", async () => {
    const { p } = provider(() => jsonResponse(200, verifiedSuccess));
    const stored = JSON.stringify((await p.verify("FXP-FUND-20261129-ABCDEFGHJK")).redacted);
    for (const secret of ["AUTH_secret", "408408", "4081", "SIG_x", "CUS_x", "someone@"]) {
      expect(stored).not.toContain(secret);
    }
  });

  it.each([
    ["failed", "FAILED"],
    ["abandoned", "ABANDONED"],
    ["reversed", "REVERSED"],
    ["ongoing", "PENDING"],
    ["something_new", "PENDING"],
  ])("maps Paystack status %s to %s", async (paystack, ours) => {
    const { p } = provider(() => jsonResponse(200, { ...verifiedSuccess, data: { ...verifiedSuccess.data, status: paystack } }));
    expect((await p.verify("FXP-FUND-20261129-ABCDEFGHJK")).status).toBe(ours);
  });

  it.each([
    [404, { status: false, message: "Transaction reference not found" }, "NOT_FOUND"],
    [400, { status: false, message: "Transaction reference not found" }, "NOT_FOUND"],
    [401, { status: false, message: "Invalid key" }, "REJECTED"],
    [400, { status: false, message: "Bad request" }, "REJECTED"],
    [429, { status: false, message: "Slow down" }, "UNAVAILABLE"],
    [502, "<html>bad gateway</html>", "UNAVAILABLE"],
  ])("classifies HTTP %i as %s", async (status, body, kind) => {
    const { p } = provider(() =>
      typeof body === "string" ? new Response(body, { status }) : jsonResponse(status, body),
    );
    await expect(p.verify("FXP-FUND-20261129-ABCDEFGHJK")).rejects.toMatchObject({ kind });
  });

  it("treats network failures as temporarily unavailable", async () => {
    const { p } = provider(() => {
      throw new TypeError("fetch failed");
    });
    await expect(p.verify("FXP-FUND-20261129-ABCDEFGHJK")).rejects.toMatchObject({ kind: "UNAVAILABLE" });
  });

  it("does not call Paystack for malformed references", async () => {
    const { p, fetchMock } = provider(() => jsonResponse(200, verifiedSuccess));
    await expect(p.verify("../../balance")).rejects.toMatchObject({ kind: "NOT_FOUND" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects incomplete or float amounts instead of guessing", async () => {
    const { p } = provider(() => jsonResponse(200, { ...verifiedSuccess, data: { ...verifiedSuccess.data, amount: 2500.5 } }));
    await expect(p.verify("FXP-FUND-20261129-ABCDEFGHJK")).rejects.toMatchObject({ kind: "UNAVAILABLE" });
  });
});

describe("webhooks", () => {
  const p = new PaystackProvider(SECRET);
  const body = JSON.stringify({ event: "charge.success", data: verifiedSuccess.data });
  const sign = (b: string, key = SECRET) => createHmac("sha512", key).update(b).digest("hex");

  it("accepts the correct HMAC-SHA512 signature of the exact raw body", () => {
    expect(p.verifyWebhookSignature(body, sign(body))).toBe(true);
    expect(p.verifyWebhookSignature(body, sign(body).toUpperCase())).toBe(true);
  });

  it("rejects missing, malformed, wrong-key and tampered signatures", () => {
    expect(p.verifyWebhookSignature(body, null)).toBe(false);
    expect(p.verifyWebhookSignature(body, "abc")).toBe(false);
    expect(p.verifyWebhookSignature(body, sign(body, "sk_test_other"))).toBe(false);
    expect(p.verifyWebhookSignature(body.replace("250000", "2500000"), sign(body))).toBe(false);
    expect(p.verifyWebhookSignature(`${body} `, sign(body))).toBe(false);
    expect(new PaystackProvider(undefined).verifyWebhookSignature(body, sign(body))).toBe(false);
  });

  it("derives a stable dedupe key and stores only redacted data", () => {
    const e = p.parseWebhook(body);
    expect(e).toMatchObject({ event: "charge.success", dedupeKey: "charge.success:4099260516", reference: "FXP-FUND-20261129-ABCDEFGHJK" });
    expect(JSON.stringify(e.payload)).not.toContain("AUTH_secret");
    expect(() => p.parseWebhook("not json")).toThrow(GatewayError);
  });
});
