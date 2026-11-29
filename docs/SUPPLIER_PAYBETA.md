# VTU supplier: Paybeta

FluxPay buys airtime, data, cable TV and electricity from **Paybeta** (https://docs.paybeta.ng/). The integration sits behind the supplier-neutral `VtuProvider` interface (`src/server/integrations/vtu/vtu-provider.ts`), so it can be swapped or joined by another supplier later.

The docs were read on 2026-11-29 (landing page, `openapi.json`, webhook reference, transaction query and the per-endpoint pages).

## Configuration

| Variable | Value |
|---|---|
| `VTU_PROVIDER` | `paybeta` |
| `VTU_PROVIDER_API_KEY` | Secret key from the Paybeta console. It is sent as the `P-API-KEY` header |
| `VTU_PROVIDER_BASE_URL` | `https://api.sandbox.paybeta.ng` (test). `https://api.paybeta.ng` (live) is **refused unless `APP_ENV=production`**, and production refuses anything else |
| `VTU_WEBHOOK_SECRET` | Optional. Only set it if the webhook signing secret is not the API key |

To get access:
1. Register at https://console.sandbox.paybeta.ng/register.
2. Email support@paybeta.ng to activate the API. KYC/KYB is required.
3. Set the webhook URL in the Paybeta console to `<APP_URL>/api/v1/webhooks/vtu`.

## What is implemented

| Capability | Endpoint used |
|---|---|
| Wallet balance | `GET /v2/wallet/balance` |
| Catalogue sync | `GET /v2/airtime/providers`, `GET /v2/data-bundle/providers`, `/v2/data-bundle/list`, `GET /v2/cable/providers`, `POST /v2/cable/bouquet`, `GET /v2/electricity/providers` |
| Customer validation | `POST /v2/cable/validate`, `POST /v2/electricity/validate` |
| Purchases | `POST /v2/airtime/purchase`, `/v2/data-bundle/purchase`, `/v2/cable/purchase`, `/v2/electricity/purchase` |
| Status | `POST /v2/transaction/query` (codes `00`/`01`/`02`/`99`) |
| Webhooks | `POST /api/v1/webhooks/vtu`. Header `Signature` = hex HMAC-SHA256 of `data.reference` |

Not used: gaming, education, bulk airtime, scheduled payments, and the Paybeta checkout. FluxPay uses Paystack for payments.

### Money rules in the adapter

- **Request amounts are whole naira integers,** as Paybeta requires. Response amounts may contain decimals, such as `chargedAmount: 97.5`. Both are converted to bigint kobo without floats; anything with more than 2 decimals is rejected.
- **Purchase outcomes:**

  | Supplier answer | Our outcome | What happens next |
  |---|---|---|
  | `status: "successful"` with HTTP 2xx | **SUCCESSFUL** | The only answer treated as delivered |
  | `status: "pending"` | **PENDING** | Never retried. Re-queried after 2 minutes, as Paybeta advises |
  | `status: "failed"` | **REJECTED** | The customer's money is only returned after the query confirms `02` (failed) or `99` (not found) and a safe delay has passed. This logic is in Phase 8 |
  | Timeout, network error, 5xx, 429, unreadable body, unknown status, or a response echoing a different reference | **UNKNOWN** | Funds stay in escrow and the order is reconciled by query. The purchase is **never re-sent** |

- **Webhooks only trigger a status query.** The signature covers only `data.reference`, so nothing else in the body is trusted.
- **Electricity tokens and vouchers are never logged or stored in webhook records.** In orders they are encrypted at rest (Phase 8).
- **Airtime and electricity are stored with a 0% supplier discount.** Paybeta's commission is applied at purchase time and reported as `chargedAmount`, so FluxPay never prices from a discount it hasn't seen. Data and cable use the listed `price` as cost; it's conservative, because the commission lowers the actual charge.

## Open questions (Paybeta's docs don't answer these)

Settle these in the sandbox with `npm run vtu:sandbox-check`, which is read-only and never purchases. Confirm the rest with support@paybeta.ng before going live.

1. **Failed and pending purchase responses.** What are the exact body and HTTP status? The docs give success examples only. *Current handling: conservative, as above.*
2. **Duplicate `reference` on purchase.** Rejected, or does it return the original? *Current handling: FluxPay never re-sends a reference to purchase; it only queries.*
3. **Reference format and length.** *Current handling: we send `[A-Za-z0-9_-]{8,50}`.*
4. **Data bundle list.** It is documented as GET with a JSON body. *Current handling: we try `GET ?service=`, then fall back to `POST` with a body.*
5. **Webhook secret.** Is it the same value as the API key? *Current handling: defaults to the API key; `VTU_WEBHOOK_SECRET` overrides it.*
6. **Webhook payloads.** What do pending, failed and reversed events look like, and does a "reversed" status exist? What is the retry policy?
7. **Electricity providers.** What is the full slug list? Some docs examples have no slug; those providers are skipped, with a sync warning.
8. **`minimuVendAmount`.** What are its units? *Assumed: naira.*
9. **Rate limits, timeouts and sandbox test numbers, meters and smartcards.**
10. **Example amounts.** In the docs examples, the request `amount` differs from the response `amount` (airtime 200 → 2000, electricity 2000 → 1000). Is that just a docs inconsistency?

## Operations

- `npm run vtu:sandbox-check -- [--smartcard N] [--meter N]` is a read-only report: balance, catalogue counts and warnings, optional validation, and the shape of a "not found" query. It refuses the live API.
- `npm run vtu:sync` loads the catalogue into `provider_products`. It is idempotent, and the Phase 8 worker will schedule it. Staff then create, price and activate retail products through the admin catalogue API (Phase 4).
