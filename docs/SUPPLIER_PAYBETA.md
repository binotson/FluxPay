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

## Sandbox findings (2026-11-29)

Real sandbox purchases were run through FluxPay's own order flow on a local database, using Paybeta test money only. These answer most of the questions the docs leave open.

| # | Question | Answer from the sandbox |
|---|---|---|
| 1 | Failed and pending responses | **Failed: HTTP 400**, `{"status":"failed","message":"Transaction failed","data":{reference, amount, chargedAmount, commission, transactionId, …}}`. A query then returns `code "02"`, `paymentStatus "Failed"`. FluxPay's handling is unchanged: a failure response is confirmed by query before any refund. No pending response was seen. |
| 2 | Duplicate `reference` | **HTTP 409** `{"status":"failed","message":"Duplicate reference","data":null}`. Nothing is charged twice. The adapter now treats any 409 or "duplicate" as **UNKNOWN** (confirm by query), because the *original* may have succeeded. |
| — | **Identical purchases (new finding)** | An airtime purchase with the same network, number and amount within **5 minutes** gets **HTTP 409** "Duplicate transaction. An identical purchase was made in the last 5 minutes." Identical **data** purchases were *not* blocked. FluxPay now refuses such an airtime quote up front (`409 DUPLICATE_PURCHASE`) with a clear message, before any money moves. |
| 3 | Reference format | `FXPV…` references of 22 characters were accepted. |
| 4 | Data bundle list | Works; 175 data plans synced. |
| 8 | `minimuVendAmount` units | Not yet checked (needs a sandbox meter). |
| 9 | Sandbox test numbers | **`08011111111` succeeds; `08031234567` always fails** (airtime and data). Test meters and smartcards are still unknown. |
| 10 | Request vs response amount | **Consistent:** airtime 100 → 100.00, 150 → 150.00, 500 → 500.00. The docs examples were wrong. |
| — | Commission | `chargedAmount` = amount − 2.5% (₦150 airtime → ₦146.25; ₦100 data → ₦97.50). FluxPay settles at the supplier's actual charge. |
| — | Duplicate DStv codes | Some bouquets share a code with an "+ Xtraview" variant at a different price (e.g. `STARTERE36` ₦6,000 and ₦12,000). The sync keeps the first and skips the duplicate with a warning, so a wrong price is never charged. **Ask Paybeta how to buy the Xtraview variants.** |

**Bug found and fixed:** for fixed-price products, FluxPay sent the supplier **our retail price** (e.g. 105 for a ₦100 plan). It now sends the supplier's own package price (the order's `faceValueKobo`), and for amount-based products (airtime, electricity) the amount the customer chose.

## Still open (ask support@paybeta.ng before going live)

5. **Webhook secret.** Is it the same value as the API key? *Current handling: `VTU_WEBHOOK_SECRET` is set; it falls back to the API key.* Webhooks can't reach localhost, so they will be verified after deployment.
6. **Webhook payloads.** What do pending, failed and reversed events look like? What is the retry policy?
7. **Electricity providers.** 13 electricity companies synced; check the list is complete.
8. **`minimuVendAmount` units**, and **sandbox test meters and smartcards** (for electricity and cable validation).
9. **Rate limits and timeouts.**
11. **Is the 5-minute identical-purchase rule the same in live**, and does it apply to data, cable or electricity there?
12. **Xtraview variants** of DStv bouquets (see above).

The read-only check is still `npm run vtu:sandbox-check` (add `-- --smartcard … --meter …` once test numbers are known).

## Operations

- `npm run vtu:sandbox-check -- [--smartcard N] [--meter N]` is a read-only report: balance, catalogue counts and warnings, optional validation, and the shape of a "not found" query. It refuses the live API.
- `npm run vtu:sync` loads the catalogue into `provider_products`. It is idempotent, and the Phase 8 worker will schedule it. Staff then create, price and activate retail products through the admin catalogue API (Phase 4).
- `npm run catalogue:price -- --markup-bps 500 [--apply]` puts every available, not-yet-listed supplier product on sale with one rule:
  - **fixed-price products** (data, cable TV) are sold at the supplier price plus the markup, rounded **up** to whole naira;
  - **airtime and electricity** are sold at face value, from ₦50 to ₦50,000 and from ₦1,000 to ₦100,000. Change the limits with `--airtime-min/max` and `--electricity-min/max`. Our margin on these is the supplier's commission.
  - **Without `--apply` it only previews.** It never touches products already listed.
  - It goes through the admin catalogue service, so it never sells below cost, and every change is audit-logged with the user agent `cli:catalogue-price`.
  - Customer-facing names have the supplier's price removed ("1GB Weekly Plan - 800 Naira" → "1GB Weekly Plan").
  - Run it again after `vtu:sync` to list new products. Existing prices are changed one by one through the admin API.
  - `npm run catalogue:price -- --fix-names [--apply]` removes the supplier's price from listed names that still show it (e.g. "Plan/750"), and changes nothing else. Each rename is audit-logged.
