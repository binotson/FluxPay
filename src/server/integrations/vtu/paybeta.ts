import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { KOBO_PER_NAIRA } from "@/lib/money";
import {
  SupplierError,
  type Delivery,
  type MeterType,
  type PurchaseInput,
  type PurchaseOutcome,
  type QueryOutcome,
  type ServiceType,
  type SupplierBiller,
  type SupplierCatalogue,
  type SupplierEnvironment,
  type SupplierNetwork,
  type SupplierProduct,
  type SupplierWebhook,
  type ValidatedCustomer,
  type ValidationInput,
  type VtuProvider,
} from "./vtu-provider";

/**
 * Paybeta VTU adapter, written to https://docs.paybeta.ng/ (read 2026-11-29).
 *
 * Documented and implemented:
 *  - Auth header `P-API-KEY`; sandbox https://api.sandbox.paybeta.ng, live https://api.paybeta.ng.
 *  - Envelope `{ status: "successful" | "failed" | "pending", message, data }`.
 *  - Amounts are integer NAIRA in requests; responses may contain decimals.
 *  - Transaction query codes: 00 successful, 01 pending, 02 failed, 99 not found.
 *    Wait 2 minutes before re-querying a pending transaction.
 *  - Webhook: header `Signature` = hex HMAC-SHA256 of `data.reference` with the secret key.
 *
 * NOT documented by Paybeta, so handled conservatively (verify in sandbox, see
 * `npm run vtu:sandbox-check` and docs/SUPPLIER_PAYBETA.md):
 *  - Failed/pending purchase response shapes and HTTP codes: anything that is
 *    not an explicit "successful" is never treated as delivered; anything not
 *    an explicit "failed" is UNKNOWN (re-query, never re-purchase).
 *  - Duplicate-reference behaviour: we never resend a reference to purchase.
 *  - The data-bundle list is documented as GET with a JSON body (not possible
 *    with fetch): we send `?service=` and fall back to POST with a body.
 *  - Whether the webhook secret equals the API key (VTU_WEBHOOK_SECRET overrides).
 *  - The full electricity provider list: providers without a slug are skipped.
 */

export const PAYBETA_HOSTS = {
  TEST: "https://api.sandbox.paybeta.ng",
  LIVE: "https://api.paybeta.ng",
} as const;

const TIMEOUT_MS = 15_000;
const PURCHASE_TIMEOUT_MS = 45_000;

type Json = Record<string, unknown>;

const NETWORKS: Record<string, SupplierNetwork & { slug: string }> = {
  mtn: { code: "MTN", name: "MTN", slug: "mtn" },
  glo: { code: "GLO", name: "Glo", slug: "glo" },
  airtel: { code: "AIRTEL", name: "Airtel", slug: "airtel" },
  "9mobile": { code: "9MOBILE", name: "9mobile", slug: "9mobile" },
};

function obj(v: unknown): Json {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {};
}
function arr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}
function str(v: unknown): string | null {
  if (typeof v === "string") return v.trim() === "" ? null : v.trim();
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return null;
}

/** "97.5", 97.5, "1,000.00" → kobo. Null for anything not a clean ≤2-decimal non-negative amount. */
export function nairaValueToKobo(v: unknown): bigint | null {
  const s = typeof v === "number" ? (Number.isFinite(v) ? String(v) : "") : typeof v === "string" ? v.replace(/,/g, "").trim() : "";
  const m = /^(\d{1,13})(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  return BigInt(m[1]!) * KOBO_PER_NAIRA + BigInt((m[2] ?? "").padEnd(2, "0"));
}

/** Paybeta takes whole naira as an integer. */
export function koboToWholeNaira(kobo: bigint): number {
  if (kobo <= 0n || kobo % KOBO_PER_NAIRA !== 0n) throw new SupplierError("Amount must be positive whole naira", "REJECTED");
  const naira = kobo / KOBO_PER_NAIRA;
  if (naira > BigInt(Number.MAX_SAFE_INTEGER)) throw new SupplierError("Amount too large", "REJECTED");
  return Number(naira);
}

/** +2348031234567 / 2348031234567 / 08031234567 → 08031234567 */
export function toLocalPhone(phone: string): string {
  const digits = phone.replace(/[\s-]/g, "");
  const m = /^(?:\+?234|0)([789][01]\d{8})$/.exec(digits);
  if (!m) throw new SupplierError("Invalid Nigerian phone number", "REJECTED");
  return `0${m[1]}`;
}

function networkFrom(item: Json): (SupplierNetwork & { slug: string }) | null {
  const hay = `${str(item.slug) ?? ""} ${str(item.name) ?? ""}`.toLowerCase();
  if (hay.includes("9mobile") || hay.includes("etisalat")) return NETWORKS["9mobile"]!;
  for (const key of ["mtn", "glo", "airtel"]) if (hay.includes(key)) return NETWORKS[key]!;
  return null;
}

function isActive(item: Json): boolean {
  const s = item.status;
  if (s === undefined || s === null) return true;
  if (typeof s === "boolean") return s;
  if (typeof s === "number") return s === 1;
  return /^(active|enabled|available|1|true)$/i.test(String(s));
}

/** "ikeja-electric" → "IKEJA_ELECTRIC" (our biller code format). */
export function slugToCode(slug: string): string {
  return slug.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 32);
}

function deliveryFrom(data: Json): Delivery {
  const token = str(data.token);
  const units = str(data.unit);
  return {
    providerTransactionId: str(data.transactionId),
    chargedKobo: nairaValueToKobo(data.chargedAmount ?? data.amountPaid),
    // Paybeta returns null, "" or "0" when there is no token.
    token: token && token !== "0" ? token : null,
    units: units && units !== "0" ? units : null,
  };
}

interface HttpResult {
  http: number;
  json: Json | null;
}

export class PaybetaProvider implements VtuProvider {
  readonly code = "PAYBETA";
  readonly name = "Paybeta";
  readonly configured: boolean;
  readonly environment: SupplierEnvironment;
  readonly requeryAfterMs = 120_000;
  private readonly baseUrl: string;

  constructor(
    private readonly opts: {
      apiKey: string | undefined;
      baseUrl: string | undefined;
      webhookSecret?: string | undefined;
      fetchImpl?: typeof fetch;
    },
  ) {
    this.baseUrl = (opts.baseUrl ?? PAYBETA_HOSTS.TEST).replace(/\/+$/, "");
    this.configured = Boolean(opts.apiKey && opts.baseUrl);
    this.environment = this.baseUrl === PAYBETA_HOSTS.LIVE ? "LIVE" : "TEST";
  }

  private get fetchImpl(): typeof fetch {
    return this.opts.fetchImpl ?? fetch;
  }

  /** Raw call. Throws SupplierError(UNAVAILABLE) only for transport failures. */
  private async call(
    method: "GET" | "POST",
    path: string,
    body?: Json,
    timeoutMs = TIMEOUT_MS,
  ): Promise<HttpResult> {
    if (!this.opts.apiKey) throw new SupplierError("Supplier is not configured", "NOT_CONFIGURED");
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers: {
          "P-API-KEY": this.opts.apiKey,
          accept: "application/json",
          "content-type": "application/json",
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new SupplierError("Could not reach the supplier", "UNAVAILABLE");
    }
    let json: Json | null = null;
    try {
      const parsed: unknown = await res.json();
      json = parsed && typeof parsed === "object" ? (parsed as Json) : null;
    } catch {
      json = null;
    }
    return { http: res.status, json };
  }

  /** For non-purchase reads: return `data` of a successful envelope or throw. */
  private async read(method: "GET" | "POST", path: string, body?: Json): Promise<Json> {
    const { http, json } = await this.call(method, path, body);
    if (http >= 500 || http === 429) throw new SupplierError(`Supplier error (HTTP ${http})`, "UNAVAILABLE");
    if (http === 404) throw new SupplierError("Not found", "NOT_FOUND");
    if (!json) throw new SupplierError("Supplier returned an unreadable response", "INVALID_RESPONSE");
    if (http >= 400 || String(json.status).toLowerCase() !== "successful") {
      throw new SupplierError(str(json.message) ?? `Supplier rejected the request (HTTP ${http})`, "REJECTED");
    }
    return json;
  }

  async getBalance(): Promise<{ availableKobo: bigint; heldKobo: bigint }> {
    const data = obj((await this.read("GET", "/v2/wallet/balance")).data);
    const available = nairaValueToKobo(data.availableBalance);
    if (available === null) throw new SupplierError("Unreadable balance", "INVALID_RESPONSE");
    return { availableKobo: available, heldKobo: nairaValueToKobo(data.lienAmount) ?? 0n };
  }

  // ─── Catalogue ────────────────────────────────────────────────────────────

  async fetchCatalogue(): Promise<SupplierCatalogue> {
    const networks = new Map<string, SupplierNetwork>();
    const billers: SupplierBiller[] = [];
    const products: SupplierProduct[] = [];
    const warnings: string[] = [];
    const completeServices: ServiceType[] = [];

    const step = async (service: ServiceType, fn: () => Promise<void>) => {
      try {
        await fn();
        completeServices.push(service);
      } catch (err) {
        warnings.push(`${service}: ${err instanceof Error ? err.message : "failed"}`);
      }
    };

    await step("AIRTIME", async () => {
      for (const item of arr((await this.read("GET", "/v2/airtime/providers")).data).map(obj)) {
        const net = networkFrom(item);
        if (!net) {
          warnings.push(`AIRTIME: unrecognised provider "${str(item.name) ?? "?"}"`);
          continue;
        }
        if (!isActive(item)) continue;
        networks.set(net.code, { code: net.code, name: net.name });
        products.push({
          code: `${net.slug}_vtu`,
          serviceType: "AIRTIME",
          networkCode: net.code,
          name: `${net.name} airtime`,
          costKobo: null,
          // Paybeta's commission is applied at purchase time and reported as
          // chargedAmount; assume none until it is actually observed.
          costDiscountBps: 0,
          validityLabel: null,
          meta: { service: `${net.slug}_vtu` },
        });
      }
    });

    await step("DATA", async () => {
      for (const item of arr((await this.read("GET", "/v2/data-bundle/providers")).data).map(obj)) {
        const net = networkFrom(item);
        if (!net || !isActive(item)) continue;
        networks.set(net.code, { code: net.code, name: net.name });
        const service = `${net.slug}_data`;
        for (const pkg of await this.listPackages("/v2/data-bundle/list", service, "GET_THEN_POST")) {
          products.push({
            code: `${service}:${pkg.code}`,
            serviceType: "DATA",
            networkCode: net.code,
            name: pkg.description,
            costKobo: pkg.priceKobo,
            costDiscountBps: null,
            validityLabel: null,
            meta: { service, code: pkg.code },
          });
        }
      }
    });

    await step("CABLE_TV", async () => {
      for (const item of arr((await this.read("GET", "/v2/cable/providers")).data).map(obj)) {
        const slug = str(item.slug);
        if (!slug || !isActive(item)) continue;
        const code = slugToCode(slug);
        billers.push({ kind: "CABLE_TV", code, name: str(item.name) ?? slug, supportsPrepaid: false, supportsPostpaid: false });
        for (const pkg of await this.listPackages("/v2/cable/bouquet", slug, "POST")) {
          products.push({
            code: `${slug}:${pkg.code}`,
            serviceType: "CABLE_TV",
            billerCode: code,
            name: pkg.description,
            costKobo: pkg.priceKobo,
            costDiscountBps: null,
            validityLabel: null,
            meta: { service: slug, packageCode: pkg.code },
          });
        }
      }
    });

    await step("ELECTRICITY", async () => {
      for (const item of arr((await this.read("GET", "/v2/electricity/providers")).data).map(obj)) {
        const slug = str(item.slug);
        if (!slug) {
          warnings.push(`ELECTRICITY: provider "${str(item.name) ?? "?"}" has no slug and was skipped`);
          continue;
        }
        if (!isActive(item)) continue;
        const code = slugToCode(slug);
        // Prepaid/postpaid support is confirmed per meter by validateCustomer.
        billers.push({ kind: "ELECTRICITY", code, name: str(item.name) ?? slug, supportsPrepaid: true, supportsPostpaid: true });
        products.push({
          code: `${slug}:electricity`,
          serviceType: "ELECTRICITY",
          billerCode: code,
          name: `${str(item.name) ?? slug} electricity`,
          costKobo: null,
          costDiscountBps: 0,
          validityLabel: null,
          meta: { service: slug },
        });
      }
    });

    return { networks: [...networks.values()], billers, products, warnings, completeServices };
  }

  private async listPackages(
    path: string,
    service: string,
    mode: "POST" | "GET_THEN_POST",
  ): Promise<{ code: string; description: string; priceKobo: bigint | null }[]> {
    let json: Json;
    if (mode === "GET_THEN_POST") {
      try {
        json = await this.read("GET", `${path}?service=${encodeURIComponent(service)}`);
      } catch (err) {
        if (err instanceof SupplierError && err.kind === "UNAVAILABLE") throw err;
        json = await this.read("POST", path, { service });
      }
    } else {
      json = await this.read("POST", path, { service });
    }
    const out = [];
    for (const p of arr(obj(json.data).packages).map(obj)) {
      const code = str(p.code);
      if (!code) continue;
      out.push({ code, description: str(p.description) ?? code, priceKobo: nairaValueToKobo(p.price) });
    }
    return out;
  }

  // ─── Customer validation ──────────────────────────────────────────────────

  async validateCustomer(input: ValidationInput): Promise<ValidatedCustomer> {
    const service = input.meta.service;
    if (!service) throw new SupplierError("Product has no supplier service", "REJECTED");
    const data =
      input.kind === "CABLE_TV"
        ? obj((await this.read("POST", "/v2/cable/validate", { service, smartCardNumber: input.smartCardNumber })).data)
        : obj(
            (
              await this.read("POST", "/v2/electricity/validate", {
                service,
                meterNumber: input.meterNumber,
                meterType: input.meterType.toLowerCase(),
              })
            ).data,
          );
    const customerName = str(data.customerName);
    if (!customerName) throw new SupplierError("The supplier could not verify this account", "REJECTED");
    return {
      customerName,
      customerAddress: str(data.customerAddress),
      // Paybeta's spelling. Units are not documented; assumed naira.
      minimumAmountKobo: nairaValueToKobo(data.minimuVendAmount ?? data.minimumVendAmount ?? data.minimumAmount),
    };
  }

  // ─── Purchase ─────────────────────────────────────────────────────────────

  private purchaseRequest(input: PurchaseInput): { path: string; body: Json } {
    const service = input.product.meta.service;
    if (!service) throw new SupplierError("Product has no supplier service", "REJECTED");
    const amount = koboToWholeNaira(input.amountKobo);
    const reference = input.reference;
    switch (input.serviceType) {
      case "AIRTIME":
        return { path: "/v2/airtime/purchase", body: { service, phoneNumber: toLocalPhone(input.destination), amount, reference } };
      case "DATA": {
        const code = input.product.meta.code;
        if (!code) throw new SupplierError("Data product has no package code", "REJECTED");
        return { path: "/v2/data-bundle/purchase", body: { service, amount, phoneNumber: toLocalPhone(input.destination), code, reference } };
      }
      case "CABLE_TV": {
        const packageCode = input.product.meta.packageCode;
        if (!packageCode || !input.customerName) throw new SupplierError("Cable purchase needs a package and a verified name", "REJECTED");
        return {
          path: "/v2/cable/purchase",
          body: { service, smartCardNumber: input.destination, amount, packageCode, customerName: input.customerName, reference },
        };
      }
      case "ELECTRICITY": {
        if (!input.meterType || !input.customerName) throw new SupplierError("Electricity purchase needs a meter type and a verified name", "REJECTED");
        return {
          path: "/v2/electricity/purchase",
          body: {
            service,
            meterNumber: input.destination,
            meterType: (input.meterType as MeterType).toLowerCase(),
            amount,
            customerName: input.customerName,
            customerAddress: input.customerAddress ?? "",
            reference,
          },
        };
      }
    }
  }

  async purchase(input: PurchaseInput): Promise<PurchaseOutcome> {
    if (!/^[A-Za-z0-9_-]{8,50}$/.test(input.reference)) {
      return { status: "REJECTED", reason: "INVALID_REQUEST", message: "Invalid reference" };
    }
    let request: { path: string; body: Json };
    try {
      request = this.purchaseRequest(input);
    } catch (err) {
      // Nothing was sent: a definite rejection.
      return { status: "REJECTED", reason: "INVALID_REQUEST", message: err instanceof Error ? err.message : null };
    }

    let result: HttpResult;
    try {
      result = await this.call("POST", request.path, request.body, PURCHASE_TIMEOUT_MS);
    } catch (err) {
      if (err instanceof SupplierError && err.kind === "NOT_CONFIGURED") {
        return { status: "REJECTED", reason: "AUTH", message: "Supplier is not configured" };
      }
      // Timeout or network failure after sending: the supplier may have charged.
      return { status: "UNKNOWN", reason: "network" };
    }
    return interpretPurchase(result, input.reference);
  }

  async queryTransaction(reference: string): Promise<QueryOutcome> {
    let result: HttpResult;
    try {
      result = await this.call("POST", "/v2/transaction/query", { reference });
    } catch {
      return { status: "UNKNOWN", reason: "network" };
    }
    return interpretQuery(result, reference);
  }

  // ─── Webhooks ─────────────────────────────────────────────────────────────

  verifyWebhook(rawBody: string, headers: Headers): SupplierWebhook | null {
    const secret = this.opts.webhookSecret ?? this.opts.apiKey;
    const signature = headers.get("signature");
    if (!secret || !signature || !/^[0-9a-f]{64}$/i.test(signature)) return null;

    let body: Json;
    try {
      body = obj(JSON.parse(rawBody));
    } catch {
      return null;
    }
    const data = obj(body.data);
    const reference = str(data.reference);
    if (!reference) return null;

    // Paybeta signs ONLY the reference, so nothing else in the body is trusted.
    const expected = createHmac("sha256", secret).update(reference, "utf8").digest();
    const given = Buffer.from(signature, "hex");
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;

    const eventType = str(body.eventType) ?? "unknown";
    const status = str(data.status) ?? "";
    return {
      eventType,
      reference,
      dedupeKey: `${eventType}:${reference}:${status}`.slice(0, 200),
      payload: {
        eventType,
        type: str(body.type),
        data: {
          reference,
          status: str(data.status),
          amount: str(data.amount),
          chargedAmount: str(data.chargedAmount),
          biller: str(data.biller),
          transactionId: str(data.transactionId),
          transactionDate: str(data.transactionDate),
          message: str(data.message)?.slice(0, 200) ?? null,
          // token / bonusToken / voucher deliberately dropped.
        },
      },
    };
  }
}

// ─── Response interpretation (exported for tests) ──────────────────────────

export function interpretPurchase(result: HttpResult, reference: string): PurchaseOutcome {
  const { http, json } = result;
  if (http >= 500 || http === 429) return { status: "UNKNOWN", reason: `http_${http}` };
  if (http === 401 || http === 403) {
    return { status: "REJECTED", reason: "AUTH", message: str(json?.message) };
  }
  if (!json) return { status: "UNKNOWN", reason: "unreadable_response" };

  const status = String(json.status ?? "").toLowerCase();
  const data = obj(json.data);
  const message = str(json.message)?.slice(0, 200) ?? null;
  // Sandbox-verified: a reused reference answers 409 "Duplicate reference" with no data.
  // The ORIGINAL purchase may have succeeded, so this says nothing about it: query.
  if (http === 409 || (message && /duplicate/i.test(message))) return { status: "UNKNOWN", reason: "duplicate_reference" };
  const echoed = str(data.reference);
  if (echoed && echoed !== reference) return { status: "UNKNOWN", reason: "reference_mismatch" };

  if (status === "successful" && http >= 200 && http < 300) return { status: "SUCCESSFUL", ...deliveryFrom(data) };
  if (status === "pending") return { status: "PENDING", providerTransactionId: str(data.transactionId) };
  if (status === "failed") {
    if (message && /insufficient/i.test(message)) return { status: "REJECTED", reason: "INSUFFICIENT_SUPPLIER_BALANCE", message };
    if (http === 400 || http === 422) return { status: "REJECTED", reason: "INVALID_REQUEST", message };
    return { status: "REJECTED", reason: "FAILED", message };
  }
  return { status: "UNKNOWN", reason: `unexpected_status_${status || "none"}_http_${http}` };
}

export function interpretQuery(result: HttpResult, reference: string): QueryOutcome {
  const { http, json } = result;
  if (http >= 500 || http === 429) return { status: "UNKNOWN", reason: `http_${http}` };
  if (!json) return { status: "UNKNOWN", reason: "unreadable_response" };
  const data = obj(json.data);
  const echoed = str(data.reference);
  if (echoed && echoed !== reference) return { status: "UNKNOWN", reason: "reference_mismatch" };

  switch (str(json.code)) {
    case "00":
      return { status: "SUCCESSFUL", ...deliveryFrom(data) };
    case "01":
      return { status: "PENDING" };
    case "02":
      return { status: "FAILED", message: str(json.message)?.slice(0, 200) ?? null };
    case "99":
      return { status: "NOT_FOUND" };
  }
  if (http === 404) return { status: "NOT_FOUND" };
  return { status: "UNKNOWN", reason: `no_code_http_${http}` };
}
