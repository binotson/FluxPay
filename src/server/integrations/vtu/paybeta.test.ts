/**
 * Paybeta adapter against SIMULATED HTTP responses shaped like the examples
 * in https://docs.paybeta.ng/ (openapi.json and the endpoint pages). No
 * network. Where the docs give no example (failed/pending purchases), the
 * tests pin down the conservative behaviour instead.
 */
import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  interpretPurchase,
  interpretQuery,
  koboToWholeNaira,
  nairaValueToKobo,
  PaybetaProvider,
  slugToCode,
  toLocalPhone,
} from "./paybeta";
import type { PurchaseInput } from "./vtu-provider";

const KEY = "simulated-paybeta-key-0000";
const SANDBOX = "https://api.sandbox.paybeta.ng";
const REF = "FXPV20261129ABCDEFGH";

type Route = (body: Record<string, unknown> | null, url: URL) => { status?: number; json?: unknown; raw?: string } | Promise<never>;

function harness(routes: Record<string, Route>) {
  const calls: { method: string; url: URL; headers: Record<string, string>; body: Record<string, unknown> | null }[] = [];
  const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
    calls.push({ method, url, headers: init?.headers as Record<string, string>, body });
    const route = routes[`${method} ${url.pathname}`];
    if (!route) return new Response(JSON.stringify({ status: "failed", message: "Not found" }), { status: 404 });
    const r = await route(body, url);
    return new Response(r.raw ?? JSON.stringify(r.json), { status: r.status ?? 200 });
  });
  const p = new PaybetaProvider({ apiKey: KEY, baseUrl: SANDBOX, fetchImpl: fetchMock as unknown as typeof fetch });
  return { p, calls };
}

const ok = (data: unknown, message = "Request processed successfully.") => ({ json: { status: "successful", message, data } });

describe("conversions", () => {
  it("parses naira values (numbers or strings, up to 2 decimals) into kobo", () => {
    expect(nairaValueToKobo(97.5)).toBe(9_750n);
    expect(nairaValueToKobo("100.00")).toBe(10_000n);
    expect(nairaValueToKobo("1,900")).toBe(190_000n);
    expect(nairaValueToKobo(196.99)).toBe(19_699n);
    expect(nairaValueToKobo(4212.45)).toBe(421_245n);
    for (const bad of [-1, "1.234", "abc", null, undefined, Number.NaN, 1e21, "1e3"]) expect(nairaValueToKobo(bad)).toBeNull();
  });

  it("sends whole naira only", () => {
    expect(koboToWholeNaira(200_000n)).toBe(2000);
    expect(() => koboToWholeNaira(200_050n)).toThrow(/whole naira/);
    expect(() => koboToWholeNaira(0n)).toThrow();
  });

  it("formats Nigerian phone numbers the way the docs show them", () => {
    expect(toLocalPhone("+2348031234567")).toBe("08031234567");
    expect(toLocalPhone("2348031234567")).toBe("08031234567");
    expect(toLocalPhone("08031234567")).toBe("08031234567");
    expect(() => toLocalPhone("+447700900123")).toThrow();
    expect(() => toLocalPhone("0803123")).toThrow();
  });

  it("turns slugs into our biller codes", () => {
    expect(slugToCode("ikeja-electric")).toBe("IKEJA_ELECTRIC");
    expect(slugToCode("dstv")).toBe("DSTV");
  });

  it("is test-mode unless pointed at the live host", () => {
    expect(new PaybetaProvider({ apiKey: KEY, baseUrl: SANDBOX }).environment).toBe("TEST");
    expect(new PaybetaProvider({ apiKey: KEY, baseUrl: "https://api.paybeta.ng/" }).environment).toBe("LIVE");
    expect(new PaybetaProvider({ apiKey: undefined, baseUrl: SANDBOX }).configured).toBe(false);
  });
});

describe("requests", () => {
  it("authenticates with the P-API-KEY header and reads the wallet balance", async () => {
    const { p, calls } = harness({ "GET /v2/wallet/balance": () => ok({ availableBalance: 4212.45, lienAmount: 0 }) });
    expect(await p.getBalance()).toEqual({ availableKobo: 421_245n, heldKobo: 0n });
    expect(calls[0]!.url.origin).toBe(SANDBOX);
    expect(calls[0]!.headers["P-API-KEY"]).toBe(KEY);
  });

  const base: Omit<PurchaseInput, "serviceType" | "product"> = { reference: REF, destination: "+2348123333394", amountKobo: 200_000n };

  it.each([
    [
      "AIRTIME",
      { ...base, serviceType: "AIRTIME", product: { code: "mtn_vtu", meta: { service: "mtn_vtu" } } },
      "/v2/airtime/purchase",
      { service: "mtn_vtu", phoneNumber: "08123333394", amount: 2000, reference: REF },
    ],
    [
      "DATA",
      { ...base, amountKobo: 10_000n, serviceType: "DATA", product: { code: "x", meta: { service: "mtn_data", code: "MTN_100_MB_DAILY_DATA_BUNDLE" } } },
      "/v2/data-bundle/purchase",
      { service: "mtn_data", amount: 100, phoneNumber: "08123333394", code: "MTN_100_MB_DAILY_DATA_BUNDLE", reference: REF },
    ],
    [
      "CABLE_TV",
      { ...base, destination: "8072916698", customerName: "TEST CUSTOMER", serviceType: "CABLE_TV", product: { code: "x", meta: { service: "gotv", packageCode: "GOTVSUPA" } } },
      "/v2/cable/purchase",
      { service: "gotv", smartCardNumber: "8072916698", amount: 2000, packageCode: "GOTVSUPA", customerName: "TEST CUSTOMER", reference: REF },
    ],
    [
      "ELECTRICITY",
      {
        ...base,
        destination: "10428776010",
        meterType: "PREPAID",
        customerName: "TEST CUSTOMER",
        customerAddress: "1 Test Street",
        serviceType: "ELECTRICITY",
        product: { code: "x", meta: { service: "ikeja-electric" } },
      },
      "/v2/electricity/purchase",
      {
        service: "ikeja-electric",
        meterNumber: "10428776010",
        meterType: "prepaid",
        amount: 2000,
        customerName: "TEST CUSTOMER",
        customerAddress: "1 Test Street",
        reference: REF,
      },
    ],
  ] as const)("builds the documented %s purchase request", async (_t, input, path, expectedBody) => {
    const { p, calls } = harness({ [`POST ${path}`]: () => ok({ reference: REF }, "Transaction successful") });
    await p.purchase(input as PurchaseInput);
    expect(calls[0]!.url.pathname).toBe(path);
    expect(calls[0]!.body).toEqual(expectedBody);
    expect(Number.isInteger(calls[0]!.body!.amount)).toBe(true);
  });

  it("refuses to send malformed purchases (nothing reaches the supplier)", async () => {
    const { p, calls } = harness({});
    const bad: PurchaseInput[] = [
      { ...base, serviceType: "AIRTIME", amountKobo: 200_050n, product: { code: "x", meta: { service: "mtn_vtu" } } },
      { ...base, serviceType: "AIRTIME", destination: "12345", product: { code: "x", meta: { service: "mtn_vtu" } } },
      { ...base, serviceType: "AIRTIME", product: { code: "x", meta: {} } },
      { ...base, serviceType: "CABLE_TV", product: { code: "x", meta: { service: "dstv", packageCode: "P" } } },
      { ...base, reference: "bad ref!", serviceType: "AIRTIME", product: { code: "x", meta: { service: "mtn_vtu" } } },
    ];
    for (const input of bad) expect((await p.purchase(input)).status).toBe("REJECTED");
    expect(calls).toHaveLength(0);
  });
});

describe("purchase outcomes", () => {
  const success = {
    status: "successful",
    message: "Transaction successful",
    data: {
      reference: REF,
      amount: 1000,
      chargedAmount: 496.5,
      commission: 3.5,
      biller: "Ikeja Electricity - IKEDC",
      customerId: "10428776010",
      token: "3193-6233-0096-7827-3805",
      unit: "44.6",
      bonusToken: "",
      transactionDate: "2024-05-03 14:27:57",
      transactionId: "17147428756489",
    },
  };

  it("SUCCESSFUL only for an explicit successful envelope, with the charged amount and token", () => {
    expect(interpretPurchase({ http: 200, json: success }, REF)).toEqual({
      status: "SUCCESSFUL",
      providerTransactionId: "17147428756489",
      chargedKobo: 49_650n,
      token: "3193-6233-0096-7827-3805",
      units: "44.6",
    });
  });

  it("treats null/empty/'0' tokens as no token (data, airtime, cable)", () => {
    const r = interpretPurchase({ http: 200, json: { ...success, data: { ...success.data, token: "0", unit: null } } }, REF);
    expect(r).toMatchObject({ status: "SUCCESSFUL", token: null, units: null });
  });

  it("PENDING when the supplier says pending: never a retry", () => {
    expect(interpretPurchase({ http: 200, json: { status: "pending", message: "Processing", data: { reference: REF } } }, REF)).toEqual({
      status: "PENDING",
      providerTransactionId: null,
    });
  });

  it("REJECTED for an explicit failure, recognising the supplier's own balance problem", () => {
    expect(
      interpretPurchase({ http: 400, json: { status: "failed", message: "Insufficient wallet balance. NGN194.00 was required but your balance was NGN50.00." } }, REF),
    ).toMatchObject({ status: "REJECTED", reason: "INSUFFICIENT_SUPPLIER_BALANCE" });
    expect(interpretPurchase({ http: 422, json: { status: "failed", message: "The phone number is invalid" } }, REF)).toMatchObject({
      status: "REJECTED",
      reason: "INVALID_REQUEST",
    });
    expect(interpretPurchase({ http: 200, json: { status: "failed", message: "Transaction failed" } }, REF)).toMatchObject({
      status: "REJECTED",
      reason: "FAILED",
    });
    expect(interpretPurchase({ http: 401, json: { message: "Unauthenticated." } }, REF)).toMatchObject({ status: "REJECTED", reason: "AUTH" });
  });

  it.each([
    ["server error", { http: 500, json: { status: "failed" } }],
    ["gateway error with HTML", { http: 502, json: null }],
    ["rate limited", { http: 429, json: null }],
    ["unreadable 200", { http: 200, json: null }],
    ["unknown status", { http: 200, json: { status: "queued" } }],
    ["successful on a non-2xx", { http: 400, json: { status: "successful" } }],
    ["someone else's reference", { http: 200, json: { ...success, data: { ...success.data, reference: "OTHER-REF-123" } } }],
    // Exact sandbox response for a reused reference (2026-11-29): the original may have succeeded.
    ["duplicate reference (409)", { http: 409, json: { status: "failed", message: "Duplicate reference", data: null } }],
  ])("UNKNOWN (re-query, never re-purchase) for: %s", (_label, result) => {
    expect(interpretPurchase(result as never, REF).status).toBe("UNKNOWN");
  });

  it("UNKNOWN when the request times out or the network drops after sending", async () => {
    const { p } = harness({
      "POST /v2/airtime/purchase": () => Promise.reject(new TypeError("fetch failed")),
    });
    const r = await p.purchase({ reference: REF, serviceType: "AIRTIME", destination: "08031234567", amountKobo: 10_000n, product: { code: "x", meta: { service: "mtn_vtu" } } });
    expect(r).toEqual({ status: "UNKNOWN", reason: "network" });
  });
});

describe("transaction query", () => {
  const q = (code: string | undefined, http = 200, data: Record<string, unknown> = { reference: REF }) =>
    interpretQuery({ http, json: { status: "successful", message: "m", code, data } }, REF);

  it("maps the documented codes 00 / 01 / 02 / 99", () => {
    expect(
      q("00", 200, { paymentStatus: "Delivered", reference: REF, amount: 100, amountPaid: 96, token: "0", unit: "0", transactionId: "T1" }),
    ).toEqual({ status: "SUCCESSFUL", providerTransactionId: "T1", chargedKobo: 9_600n, token: null, units: null });
    expect(q("01")).toEqual({ status: "PENDING" });
    expect(q("02")).toMatchObject({ status: "FAILED" });
    expect(q("99")).toEqual({ status: "NOT_FOUND" });
  });

  it("is UNKNOWN without a code, on server errors, or for a different reference", () => {
    expect(q(undefined).status).toBe("UNKNOWN");
    expect(interpretQuery({ http: 503, json: null }, REF).status).toBe("UNKNOWN");
    expect(q("00", 200, { reference: "OTHER" }).status).toBe("UNKNOWN");
  });

  it("posts the reference to /v2/transaction/query", async () => {
    const { p, calls } = harness({ "POST /v2/transaction/query": () => ({ json: { status: "successful", code: "01", data: {} } }) });
    expect(await p.queryTransaction(REF)).toEqual({ status: "PENDING" });
    expect(calls[0]!.body).toEqual({ reference: REF });
  });
});

describe("catalogue", () => {
  const routes: Record<string, Route> = {
    "GET /v2/airtime/providers": () =>
      ok([
        { name: "MTN VTU", slug: "mtn-vtu", status: "active" },
        { name: "AIrtel VTU", slug: "airtel-vtu", status: "active" },
        { name: "Unknown Telco VTU", slug: "unknown-vtu" },
      ]),
    "GET /v2/data-bundle/providers": () => ok([{ name: "MTN Data", slug: "mtn-data", status: "active" }]),
    // Documented as GET with a JSON body; the sandbox may need POST instead.
    "GET /v2/data-bundle/list": () => ({ status: 405, json: { status: "failed", message: "Method not allowed" } }),
    "POST /v2/data-bundle/list": (body) =>
      body?.service === "mtn_data"
        ? ok({ packages: [{ code: "MTN_100_MB_DAILY_DATA_BUNDLE", description: "MTN 100MB 1 Day", price: "100.00" }] })
        : { status: 422, json: { status: "failed" } },
    "GET /v2/cable/providers": () => ok([{ name: "GOtv", slug: "gotv", status: "active" }]),
    "POST /v2/cable/bouquet": () => ok({ packages: [{ code: "GOTVSUPA", description: "GOtv Supa", price: "1900" }] }),
    "GET /v2/electricity/providers": () =>
      ok([
        { name: "Ikeja Electric", slug: "ikeja-electric", status: "active" },
        { name: "Abuja Electricity" },
      ]),
  };

  it("maps every category, falling back to POST for the bundle list", async () => {
    const { p, calls } = harness(routes);
    const c = await p.fetchCatalogue();
    expect(c.completeServices.sort()).toEqual(["AIRTIME", "CABLE_TV", "DATA", "ELECTRICITY"]);
    expect(c.networks.map((n) => n.code).sort()).toEqual(["AIRTEL", "MTN"]);
    expect(c.billers).toEqual([
      { kind: "CABLE_TV", code: "GOTV", name: "GOtv", supportsPrepaid: false, supportsPostpaid: false },
      { kind: "ELECTRICITY", code: "IKEJA_ELECTRIC", name: "Ikeja Electric", supportsPrepaid: true, supportsPostpaid: true },
    ]);
    expect(c.products.find((x) => x.serviceType === "DATA")).toMatchObject({
      code: "mtn_data:MTN_100_MB_DAILY_DATA_BUNDLE",
      networkCode: "MTN",
      costKobo: 10_000n,
      meta: { service: "mtn_data", code: "MTN_100_MB_DAILY_DATA_BUNDLE" },
    });
    expect(c.products.find((x) => x.serviceType === "AIRTIME" && x.networkCode === "AIRTEL")).toMatchObject({
      meta: { service: "airtel_vtu" },
      costDiscountBps: 0,
    });
    expect(c.products.find((x) => x.serviceType === "CABLE_TV")).toMatchObject({ costKobo: 190_000n, meta: { service: "gotv", packageCode: "GOTVSUPA" } });
    expect(c.warnings.join("\n")).toMatch(/Unknown Telco/);
    expect(c.warnings.join("\n")).toMatch(/Abuja Electricity.*no slug/);
    expect(calls.find((x) => x.method === "GET" && x.url.pathname === "/v2/data-bundle/list")!.url.searchParams.get("service")).toBe("mtn_data");
  });

  it("reports a failed category as incomplete instead of an empty one", async () => {
    const { p } = harness({ ...routes, "GET /v2/cable/providers": () => ({ status: 503, json: null }) });
    const c = await p.fetchCatalogue();
    expect(c.completeServices).not.toContain("CABLE_TV");
    expect(c.completeServices).toContain("DATA");
    expect(c.warnings.some((w) => w.startsWith("CABLE_TV"))).toBe(true);
  });
});

describe("customer validation", () => {
  it("returns the name and the minimum vend amount (Paybeta's field spelling)", async () => {
    const { p, calls } = harness({
      "POST /v2/electricity/validate": () =>
        ok({ customerName: "TEST CUSTOMER", customerAddress: "1 Test Street", meterNumber: "10428776010", meterType: "PREPAID", minimuVendAmount: 6.72 }),
    });
    expect(
      await p.validateCustomer({ kind: "ELECTRICITY", meta: { service: "ikeja-electric" }, meterNumber: "10428776010", meterType: "PREPAID" }),
    ).toEqual({ customerName: "TEST CUSTOMER", customerAddress: "1 Test Street", minimumAmountKobo: 672n });
    expect(calls[0]!.body).toEqual({ service: "ikeja-electric", meterNumber: "10428776010", meterType: "prepaid" });
  });

  it("rejects accounts the supplier cannot verify", async () => {
    const { p } = harness({ "POST /v2/cable/validate": () => ({ status: 400, json: { status: "failed", message: "Invalid smartcard" } }) });
    await expect(p.validateCustomer({ kind: "CABLE_TV", meta: { service: "gotv" }, smartCardNumber: "000" })).rejects.toMatchObject({ kind: "REJECTED" });
  });
});

describe("webhooks", () => {
  const p = new PaybetaProvider({ apiKey: KEY, baseUrl: SANDBOX });
  const body = JSON.stringify({
    eventType: "transaction.successful",
    type: "data",
    data: { reference: REF, amount: "300.00", status: "SUCCESSFUL", token: "SECRET-TOKEN-1234", voucher: "V-1" },
  });
  const sig = (reference: string, key = KEY) => createHmac("sha256", key).update(reference).digest("hex");
  const h = (signature?: string) => new Headers(signature ? { Signature: signature } : {});

  it("accepts the documented HMAC-SHA256 of data.reference in the Signature header", () => {
    const e = p.verifyWebhook(body, h(sig(REF)));
    expect(e).toMatchObject({ eventType: "transaction.successful", reference: REF, dedupeKey: `transaction.successful:${REF}:SUCCESSFUL` });
    expect(p.verifyWebhook(body, h(sig(REF).toUpperCase()))).not.toBeNull();
  });

  it("never stores the token or voucher", () => {
    const stored = JSON.stringify(p.verifyWebhook(body, h(sig(REF)))!.payload);
    expect(stored).not.toContain("SECRET-TOKEN");
    expect(stored).not.toContain("V-1");
  });

  it("rejects missing, malformed and wrong-key signatures, and signatures for another reference", () => {
    expect(p.verifyWebhook(body, h())).toBeNull();
    expect(p.verifyWebhook(body, h("abc"))).toBeNull();
    expect(p.verifyWebhook(body, h(sig(REF, "other-key")))).toBeNull();
    expect(p.verifyWebhook(body, h(sig("SOME-OTHER-REF")))).toBeNull();
    expect(p.verifyWebhook("not json", h(sig(REF)))).toBeNull();
  });

  it("uses VTU_WEBHOOK_SECRET when it differs from the API key", () => {
    const q = new PaybetaProvider({ apiKey: KEY, baseUrl: SANDBOX, webhookSecret: "separate-webhook-secret" });
    expect(q.verifyWebhook(body, h(sig(REF)))).toBeNull();
    expect(q.verifyWebhook(body, h(sig(REF, "separate-webhook-secret")))).not.toBeNull();
  });
});
