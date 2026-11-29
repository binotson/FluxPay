/**
 * Payment gateway abstraction. Services depend on this interface, never on a
 * vendor SDK, so the gateway can be faked in tests and replaced later.
 */

export type GatewayEnvironment = "TEST" | "LIVE";

/** Normalised gateway outcome. Anything not clearly final stays PENDING. */
export type GatewayPaymentStatus = "SUCCESSFUL" | "FAILED" | "ABANDONED" | "PENDING" | "REVERSED";

export interface InitializeInput {
  reference: string;
  amountKobo: bigint;
  currency: string;
  email: string;
  callbackUrl: string;
  metadata: Record<string, string>;
}

export interface InitializeResult {
  authorizationUrl: string;
  accessCode: string | null;
}

export interface VerifiedPayment {
  reference: string;
  status: GatewayPaymentStatus;
  amountKobo: bigint;
  currency: string;
  /** The gateway's own transaction id. */
  providerTransactionId: string | null;
  feeKobo: bigint | null;
  paidAt: Date | null;
  channel: string | null;
  /** Customer-safe reason for failures (never raw card data). */
  gatewayMessage: string | null;
  /** Redacted copy of the gateway response, for audit. */
  redacted: Record<string, unknown>;
}

export interface WebhookEvent {
  event: string;
  /** Stable de-duplication key (event + gateway id). */
  dedupeKey: string;
  reference: string | null;
  payload: Record<string, unknown>;
}

export class GatewayError extends Error {
  constructor(
    message: string,
    /** UNAVAILABLE: network/5xx (safe to retry later). REJECTED: the gateway said no. NOT_FOUND: unknown reference. */
    public readonly kind: "UNAVAILABLE" | "REJECTED" | "NOT_FOUND" | "NOT_CONFIGURED",
  ) {
    super(message);
    this.name = "GatewayError";
  }
}

export interface PaymentProvider {
  readonly name: "PAYSTACK";
  readonly configured: boolean;
  readonly environment: GatewayEnvironment;
  initialize(input: InitializeInput): Promise<InitializeResult>;
  verify(reference: string): Promise<VerifiedPayment>;
  /** Checks the signature over the exact raw request body. */
  verifyWebhookSignature(rawBody: string, signature: string | null): boolean;
  parseWebhook(rawBody: string): WebhookEvent;
}
