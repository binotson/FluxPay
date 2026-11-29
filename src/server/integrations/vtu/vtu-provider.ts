/**
 * VTU supplier abstraction. Order fulfilment (Phase 8) depends only on this
 * interface, so suppliers can be added or swapped without touching the
 * purchase flow. Amounts are always bigint kobo here; adapters convert to
 * whatever the supplier uses.
 */

export type SupplierEnvironment = "TEST" | "LIVE";
export type ServiceType = "DATA" | "AIRTIME" | "CABLE_TV" | "ELECTRICITY";
export type MeterType = "PREPAID" | "POSTPAID";

// ─── Catalogue ──────────────────────────────────────────────────────────────

export interface SupplierNetwork {
  /** Our internal code, e.g. "MTN" (must match ^[A-Z0-9_]{2,32}$). */
  code: string;
  name: string;
}

export interface SupplierBiller {
  kind: "CABLE_TV" | "ELECTRICITY";
  code: string;
  name: string;
  supportsPrepaid: boolean;
  supportsPostpaid: boolean;
}

export interface SupplierProduct {
  /** The supplier's own product code (unique per supplier). */
  code: string;
  serviceType: ServiceType;
  networkCode?: string;
  billerCode?: string;
  name: string;
  /** Fixed-price products: what we expect to be charged. */
  costKobo: bigint | null;
  /** Face-value products: supplier discount, if known (0 = assume none). */
  costDiscountBps: number | null;
  validityLabel: string | null;
  /** Adapter-private data needed to buy it (e.g. the supplier's service slug). */
  meta: Record<string, string>;
}

export interface SupplierCatalogue {
  networks: SupplierNetwork[];
  billers: SupplierBiller[];
  products: SupplierProduct[];
  /** Things the adapter skipped, with reasons (logged by the sync). */
  warnings: string[];
  /**
   * Service types fetched completely. Only these may have missing products
   * marked unavailable; a failed fetch must not wipe a category.
   */
  completeServices: ServiceType[];
}

// ─── Customer validation ────────────────────────────────────────────────────

export type ValidationInput =
  | { kind: "CABLE_TV"; meta: Record<string, string>; smartCardNumber: string }
  | { kind: "ELECTRICITY"; meta: Record<string, string>; meterNumber: string; meterType: MeterType };

export interface ValidatedCustomer {
  customerName: string;
  customerAddress: string | null;
  /** Smallest amount the biller accepts, if the supplier reports one. */
  minimumAmountKobo: bigint | null;
}

// ─── Purchases ──────────────────────────────────────────────────────────────

export interface PurchaseInput {
  /** Generated once per attempt by FluxPay; reused for every status query. */
  reference: string;
  serviceType: ServiceType;
  product: { code: string; meta: Record<string, string> };
  /** Phone (E.164), smartcard or meter number. */
  destination: string;
  amountKobo: bigint;
  customerName?: string;
  customerAddress?: string;
  meterType?: MeterType;
}

export interface Delivery {
  providerTransactionId: string | null;
  /** What the supplier actually charged us, when reported. */
  chargedKobo: bigint | null;
  /** Electricity token / PIN. Sensitive: encrypt at rest, never log. */
  token: string | null;
  units: string | null;
}

/**
 * - SUCCESSFUL: the supplier confirmed delivery.
 * - PENDING:    accepted but not confirmed. Do NOT retry; query later.
 * - REJECTED:   the supplier said it failed. Confirm with queryTransaction
 *               before returning the customer's money.
 * - UNKNOWN:    timeout / network / server error / unparseable answer. The
 *               supplier may or may not have charged. Query later; never retry.
 */
export type PurchaseOutcome =
  | ({ status: "SUCCESSFUL" } & Delivery)
  | { status: "PENDING"; providerTransactionId: string | null }
  | { status: "REJECTED"; reason: RejectionReason; message: string | null }
  | { status: "UNKNOWN"; reason: string };

export type RejectionReason = "INSUFFICIENT_SUPPLIER_BALANCE" | "INVALID_REQUEST" | "AUTH" | "FAILED";

/**
 * - NOT_FOUND: the supplier has no record. Only treat as "never happened"
 *   after a safe delay (the supplier may not have registered it yet).
 */
export type QueryOutcome =
  | ({ status: "SUCCESSFUL" } & Delivery)
  | { status: "PENDING" }
  | { status: "FAILED"; message: string | null }
  | { status: "NOT_FOUND" }
  | { status: "UNKNOWN"; reason: string };

// ─── Webhooks ───────────────────────────────────────────────────────────────

export interface SupplierWebhook {
  eventType: string;
  reference: string;
  dedupeKey: string;
  /** Redacted (no tokens). Informational only: always re-query the status. */
  payload: Record<string, unknown>;
}

export class SupplierError extends Error {
  constructor(
    message: string,
    public readonly kind: "NOT_CONFIGURED" | "UNAVAILABLE" | "REJECTED" | "NOT_FOUND" | "INVALID_RESPONSE",
  ) {
    super(message);
    this.name = "SupplierError";
  }
}

export interface VtuProvider {
  /** Matches service_providers.code, e.g. "PAYBETA". */
  readonly code: string;
  readonly name: string;
  readonly configured: boolean;
  readonly environment: SupplierEnvironment;
  /** Minimum wait before a query may treat NOT_FOUND / PENDING as meaningful. */
  readonly requeryAfterMs: number;

  getBalance(): Promise<{ availableKobo: bigint; heldKobo: bigint }>;
  fetchCatalogue(): Promise<SupplierCatalogue>;
  validateCustomer(input: ValidationInput): Promise<ValidatedCustomer>;
  /** Never throws for outcome reasons: always returns a PurchaseOutcome. */
  purchase(input: PurchaseInput): Promise<PurchaseOutcome>;
  queryTransaction(reference: string): Promise<QueryOutcome>;
  /** Authenticate a webhook; returns the parsed event or null if the signature is invalid. */
  verifyWebhook(rawBody: string, headers: Headers): SupplierWebhook | null;
}
