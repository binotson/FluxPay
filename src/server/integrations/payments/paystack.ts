import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import {
  GatewayError,
  type GatewayEnvironment,
  type GatewayPaymentStatus,
  type InitializeInput,
  type InitializeResult,
  type PaymentProvider,
  type VerifiedPayment,
  type WebhookEvent,
} from "./payment-provider";

/**
 * Paystack adapter (https://paystack.com/docs/api/).
 *
 *  - Amounts are sent and received in kobo (integers), never naira floats.
 *  - Webhooks are signed with HMAC-SHA512 of the raw body using the SECRET
 *    key (header `x-paystack-signature`); there is no separate webhook secret.
 *  - The secret key never leaves the server and is never logged.
 */

const BASE_URL = "https://api.paystack.co";
const TIMEOUT_MS = 15_000;

/** Paystack transaction statuses → ours. Unknown values stay PENDING. */
const STATUS_MAP: Record<string, GatewayPaymentStatus> = {
  success: "SUCCESSFUL",
  failed: "FAILED",
  abandoned: "ABANDONED",
  reversed: "REVERSED",
  ongoing: "PENDING",
  pending: "PENDING",
  processing: "PENDING",
  queued: "PENDING",
};

type Json = Record<string, unknown>;

function asObject(v: unknown): Json {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {};
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : typeof v === "number" ? String(v) : null;
}

function koboFrom(v: unknown): bigint | null {
  if (typeof v === "number" && Number.isSafeInteger(v) && v >= 0) return BigInt(v);
  if (typeof v === "string" && /^\d{1,15}$/.test(v)) return BigInt(v);
  return null;
}

/** Keep what we need for audit; drop card/bank/authorization and customer PII. */
export function redactPaystackTransaction(data: Json): Json {
  const customer = asObject(data.customer);
  const email = str(customer.email);
  return {
    id: data.id ?? null,
    reference: data.reference ?? null,
    status: data.status ?? null,
    amount: data.amount ?? null,
    currency: data.currency ?? null,
    fees: data.fees ?? null,
    channel: data.channel ?? null,
    gateway_response: data.gateway_response ?? null,
    paid_at: data.paid_at ?? data.paidAt ?? null,
    domain: data.domain ?? null,
    customer_email_domain: email?.split("@")[1] ?? null,
  };
}

export function mapPaystackTransaction(data: Json): VerifiedPayment {
  const reference = str(data.reference);
  const amount = koboFrom(data.amount);
  const currency = str(data.currency);
  if (!reference || amount === null || !currency) {
    throw new GatewayError("Paystack returned an incomplete transaction", "UNAVAILABLE");
  }
  const rawStatus = String(data.status ?? "").toLowerCase();
  const paidAtRaw = str(data.paid_at) ?? str(data.paidAt);
  const paidAt = paidAtRaw ? new Date(paidAtRaw) : null;
  return {
    reference,
    status: STATUS_MAP[rawStatus] ?? "PENDING",
    amountKobo: amount,
    currency: currency.toUpperCase(),
    providerTransactionId: str(data.id),
    feeKobo: koboFrom(data.fees),
    paidAt: paidAt && !Number.isNaN(paidAt.getTime()) ? paidAt : null,
    channel: str(data.channel),
    gatewayMessage: str(data.gateway_response)?.slice(0, 200) ?? null,
    redacted: redactPaystackTransaction(data),
  };
}

export class PaystackProvider implements PaymentProvider {
  readonly name = "PAYSTACK" as const;
  readonly configured: boolean;
  readonly environment: GatewayEnvironment;

  constructor(
    private readonly secretKey: string | undefined,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly baseUrl: string = BASE_URL,
  ) {
    this.configured = Boolean(secretKey);
    this.environment = secretKey?.startsWith("sk_live_") ? "LIVE" : "TEST";
  }

  private async request(method: "GET" | "POST", path: string, body?: Json): Promise<Json> {
    if (!this.secretKey) throw new GatewayError("Paystack is not configured", "NOT_CONFIGURED");
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${this.secretKey}`,
          "content-type": "application/json",
          accept: "application/json",
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new GatewayError("Could not reach Paystack", "UNAVAILABLE");
    }

    let json: Json = {};
    try {
      json = asObject(await res.json());
    } catch {
      // Non-JSON error page; handled by status below.
    }
    const message = str(json.message) ?? `HTTP ${res.status}`;
    // Paystack answers an unknown reference with HTTP 400 "Transaction reference not found"
    // (observed against the live test API, 2026-11-29).
    if (res.status === 404 || /reference not found/i.test(message)) throw new GatewayError(message, "NOT_FOUND");
    if (res.status >= 500 || res.status === 429) throw new GatewayError(message, "UNAVAILABLE");
    if (!res.ok || json.status !== true) throw new GatewayError(message, "REJECTED");
    return asObject(json.data);
  }

  async initialize(input: InitializeInput): Promise<InitializeResult> {
    if (input.amountKobo > BigInt(Number.MAX_SAFE_INTEGER)) throw new GatewayError("Amount too large", "REJECTED");
    const data = await this.request("POST", "/transaction/initialize", {
      email: input.email,
      // Paystack takes the amount in the currency's subunit (kobo) as an integer.
      amount: Number(input.amountKobo),
      currency: input.currency,
      reference: input.reference,
      callback_url: input.callbackUrl,
      metadata: input.metadata,
    });
    const authorizationUrl = str(data.authorization_url);
    if (!authorizationUrl || !authorizationUrl.startsWith("https://")) {
      throw new GatewayError("Paystack did not return a checkout URL", "UNAVAILABLE");
    }
    return { authorizationUrl, accessCode: str(data.access_code) };
  }

  async verify(reference: string): Promise<VerifiedPayment> {
    if (!/^[A-Za-z0-9._=-]{6,100}$/.test(reference)) throw new GatewayError("Invalid reference", "NOT_FOUND");
    return mapPaystackTransaction(await this.request("GET", `/transaction/verify/${encodeURIComponent(reference)}`));
  }

  verifyWebhookSignature(rawBody: string, signature: string | null): boolean {
    if (!this.secretKey || !signature || !/^[0-9a-f]{128}$/i.test(signature)) return false;
    const expected = createHmac("sha512", this.secretKey).update(rawBody, "utf8").digest();
    const given = Buffer.from(signature, "hex");
    return given.length === expected.length && timingSafeEqual(given, expected);
  }

  parseWebhook(rawBody: string): WebhookEvent {
    let parsed: Json;
    try {
      parsed = asObject(JSON.parse(rawBody));
    } catch {
      throw new GatewayError("Malformed webhook body", "REJECTED");
    }
    const event = str(parsed.event) ?? "unknown";
    const data = asObject(parsed.data);
    const id = str(data.id) ?? str(data.reference) ?? "none";
    return {
      event,
      dedupeKey: `${event}:${id}`,
      reference: str(data.reference),
      // Store only the redacted transaction, not card/authorization details.
      payload: { event, data: redactPaystackTransaction(data) },
    };
  }
}
