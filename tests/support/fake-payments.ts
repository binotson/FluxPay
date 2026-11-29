/**
 * SIMULATED payment gateway for automated tests. It does not talk to
 * Paystack. Webhook signatures use the real Paystack scheme (HMAC-SHA512 of
 * the raw body with the secret key) via the real PaystackProvider, so
 * signature handling is exercised for real.
 */
import { createHmac } from "node:crypto";
import {
  GatewayError,
  type GatewayPaymentStatus,
  type InitializeInput,
  type InitializeResult,
  type PaymentProvider,
  type VerifiedPayment,
} from "@/server/integrations/payments/payment-provider";
import { PaystackProvider } from "@/server/integrations/payments/paystack";

export const FAKE_SECRET = "sk_test_simulated_only_0000000000000000";

export interface GatewayRecord {
  status: GatewayPaymentStatus;
  amountKobo?: bigint;
  currency?: string;
  feeKobo?: bigint | null;
}

export class FakePaymentProvider implements PaymentProvider {
  readonly name = "PAYSTACK" as const;
  configured = true;
  environment: "TEST" | "LIVE" = "TEST";
  initialized: InitializeInput[] = [];
  verifyCalls: string[] = [];
  /** What the gateway will say for each reference (missing = not found). */
  records = new Map<string, GatewayRecord>();
  failInitialize: GatewayError | null = null;
  failVerify: GatewayError | null = null;
  private real = new PaystackProvider(FAKE_SECRET);

  async initialize(input: InitializeInput): Promise<InitializeResult> {
    if (this.failInitialize) throw this.failInitialize;
    this.initialized.push(input);
    return { authorizationUrl: `https://checkout.paystack.invalid/${input.reference}`, accessCode: "simulated" };
  }

  /** Simulate the customer paying (or not) at checkout. */
  settle(reference: string, record: GatewayRecord) {
    this.records.set(reference, record);
  }

  async verify(reference: string): Promise<VerifiedPayment> {
    this.verifyCalls.push(reference);
    if (this.failVerify) throw this.failVerify;
    const rec = this.records.get(reference);
    if (!rec) throw new GatewayError("Transaction reference not found", "NOT_FOUND");
    const init = this.initialized.find((i) => i.reference === reference);
    return {
      reference,
      status: rec.status,
      amountKobo: rec.amountKobo ?? init?.amountKobo ?? 0n,
      currency: rec.currency ?? init?.currency ?? "NGN",
      providerTransactionId: `sim_${reference}`,
      feeKobo: rec.feeKobo ?? null,
      paidAt: rec.status === "SUCCESSFUL" ? new Date("2026-11-29T10:00:00Z") : null,
      channel: "card",
      gatewayMessage: rec.status === "SUCCESSFUL" ? "Approved" : "Declined",
      redacted: { simulated: true, reference, status: rec.status },
    };
  }

  verifyWebhookSignature(rawBody: string, signature: string | null): boolean {
    return this.real.verifyWebhookSignature(rawBody, signature);
  }

  parseWebhook(rawBody: string) {
    return this.real.parseWebhook(rawBody);
  }
}

/** A Paystack-shaped webhook body and its valid signature. */
export function signedWebhook(
  event: string,
  data: Record<string, unknown>,
  secret = FAKE_SECRET,
): { body: string; signature: string } {
  const body = JSON.stringify({ event, data });
  return { body, signature: createHmac("sha512", secret).update(body).digest("hex") };
}
