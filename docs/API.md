# API reference (`/api/v1`)

Every response uses one envelope:

```json
{ "ok": true,  "data": … }
{ "ok": false, "error": { "code": "…", "message": "…", "details": … } }
```

- Money is **kobo as a decimal string** (`"105000"` = ₦1,050.00). Never send amounts as JSON numbers.
- Every response carries `x-request-id` and `cache-control: no-store`.
- Cookie-authenticated writes must come from the app's own origin (CSRF check).
- Request bodies are strict: unknown fields are rejected with `400 VALIDATION_FAILED`. Query strings are strict too, and a repeated parameter is also rejected.

## Health

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/health` | none | Liveness, no database |
| GET | `/health/ready` | none | Database ping. 503 when unreachable |

## Authentication and account (Phase 2)

| Method | Path | Auth | Notes |
|---|---|---|---|
| POST | `/auth/session` | none | `{ idToken, referralCode? }`. Sets the HttpOnly session cookie and creates the account on first sign-in |
| DELETE | `/auth/session` | cookie | `{ allDevices? }`. Signs out |
| GET | `/me` | signed in | Own profile |
| PATCH | `/me` | signed in | `{ displayName?, preferences? }` |
| POST | `/me/email-verification` | signed in | Re-reads the verification status from Firebase |
| POST / DELETE | `/me/deletion-request` | signed in | Request or withdraw account deletion |

## Wallet and funding (Phases 5–6)

| Method | Path | Auth | Notes |
|---|---|---|---|
| GET | `/wallet` | signed in | Own balance and the 20 most recent ledger movements |
| POST | `/payments/funding` | signed in, **verified email** | `{ "amountKobo": "500000" }`. Whole naira, ₦100–₦500,000. Rate limit: 10/hour. Returns `{ reference, amountKobo, authorizationUrl }`; send the customer to `authorizationUrl` |
| POST | `/payments/funding/:reference/confirm` | signed in (own payment) | Re-verifies with Paystack and credits the wallet exactly once. Returns `{ reference, status, amountKobo, credited, message }`. Idempotent. Rate limit: 30/10 min |
| POST | `/webhooks/paystack` | `x-paystack-signature` | Server-to-server. HMAC-SHA512 of the raw body with the secret key. Bad signature → 401, and nothing is stored |

How a payment is confirmed:
- **The browser redirect and the webhook body are never trusted.** Every confirmation calls Paystack's verify API and checks the reference, amount and currency against our record.
- **A mismatch is never credited.** The payment is marked `FAILED` with `AMOUNT_MISMATCH` and an error is logged for staff.
- **Duplicates are harmless.** Webhooks are de-duplicated by `event:data.id`, and the redirect, webhook and reconciler can all race safely.
- **The webhook returns 503 when Paystack is unreachable,** so Paystack retries later.

`status` is one of `PENDING`, `SUCCESSFUL`, `FAILED`, `ABANDONED`, `REVERSED`. Paystack sends the customer back to `/wallet/funding/complete?reference=…`.

## Assistant (Phase 9)

| Method | Path | Auth | Notes |
|---|---|---|---|
| POST | `/assistant/messages` | signed in | `{ message (1–1000 chars), conversationId?, voiceTranscript? }` → `{ conversationId, message, cards[] }`. `voiceTranscript` is the raw transcript when the message started as speech: it is stored, and the conversation is marked VOICE. The model sees `message`, which is what the user reviewed and sent. Rate limits: 20 per 10 min per user and `AI_DAILY_MESSAGE_LIMIT` per day. 503 if no model is configured |
| POST | `/assistant/transcribe` | signed in | Body: `audio/wav`, 16-bit PCM, 8–48 kHz, 0.3–30 s, ≤ 1 MB → `{ text }`. **Only fills the message box:** it never sends a message or buys anything. The audio is not stored or logged; `ai_usage` records `kind: stt` and the seconds. Rate limits: 20 per 10 min and `AI_DAILY_MESSAGE_LIMIT` per day. Errors: 413 (too long or too large), 415 (not WAV), 503 (voice not configured or the provider failed) |
| GET | `/assistant/conversations` | signed in | Own conversations |
| GET | `/assistant/conversations/:id` | signed in (own) | User and assistant messages only |
| POST | `/assistant/confirmations/:id/approve` | signed in, **verified email** | `{ token }` from the card. The **only** way an assistant purchase is paid: checks the user, the single-use token (stored hashed), the expiry, and the payload hash of the exact purchase shown; then `confirmOrder` with idempotency key `ai-confirm-<id>`. Repeat taps return the same order |
| POST | `/assistant/confirmations/:id/decline` | signed in (own) | `{ token }`. Cancels the card and its quote |

The model's tools are `search_products`, `list_providers`, `get_wallet_balance`, `prepare_purchase`, `get_recent_orders` and `get_order_status`.
- No tool can pay, and no tool accepts a user id; the user comes from the session.
- `prepare_purchase` creates a quote and a confirmation card. The model never receives the card's token.

## Orders (Phase 8)

| Method | Path | Auth | Notes |
|---|---|---|---|
| POST | `/orders/quote` | signed in | `{ productSlug, destination, amountKobo?, meterType? }`. Verifies the smartcard or meter with the supplier. Holds the price for **5 minutes**. No money moves. `409 DUPLICATE_PURCHASE` for the same airtime (number and amount) bought in the last 5 minutes, which the supplier would refuse. Rate limit: 30/10 min |
| POST | `/orders/:id/confirm` | signed in, **verified email**, header `Idempotency-Key` (16–100 chars, one per quote) | Holds the funds and buys. Repeating with the same key never buys twice. Errors: `INSUFFICIENT_FUNDS`, `QUOTE_EXPIRED`, `PRICE_CHANGED`, `PRODUCT_UNAVAILABLE`. Rate limit: 20/10 min |
| GET | `/orders?cursor=&limit=` | signed in | Own purchases, newest first. Destinations are masked. Unconfirmed quotes are hidden |
| GET | `/orders/:id` | signed in (own order) | Full destination. The electricity token is included once delivered; it is stored encrypted |
| POST | `/orders/:id/refund-request` | signed in (own order) | `{ reason }`. Delivered orders only, within 7 days |
| GET | `/admin/refunds?status=` | `refunds.approve` (MFA) | |
| POST | `/admin/refunds/:id/approve` and `/reject` | `refunds.approve` (MFA) | `{ reason }`. Audited. Approval posts a ledger REFUND (wallet ← revenue) |

Order statuses customers see:
- `QUOTED`, then `PROCESSING`.
- Then `SUCCESSFUL`, `PENDING` (being confirmed with the provider) or `FAILED` (money returned).
- `RECONCILIATION_REQUIRED` is shown to customers as "Processing"; staff are alerted.
- `REFUND_PENDING`, then `REFUNDED`.
- `EXPIRED` (a quote that was never confirmed).

## Supplier webhooks (Phase 7)

| Method | Path | Auth | Notes |
|---|---|---|---|
| POST | `/webhooks/vtu` | `Signature` header | Paybeta. The header is the hex HMAC-SHA256 of `data.reference`. Events are stored once (deduplicated by event, reference and status) and processed in Phase 8 by re-querying the supplier, never by trusting the body. Bad signature → 401, and nothing is stored |

## Catalogue (public, Phase 4)

No sign-in is needed.

These endpoints list only products that are on sale right now:
- the product, its category and its network or biller are active;
- an available offer exists from an active supplier in the right environment;
- the price is never below cost.

Costs, margins and supplier identities are never included. Unknown and unavailable products both return the same `404`.

| Method | Path | Query | Returns |
|---|---|---|---|
| GET | `/catalogue/categories` | — | Categories with `productCount` |
| GET | `/catalogue/networks` | `serviceType=DATA\|AIRTIME` | Networks with products on sale |
| GET | `/catalogue/billers` | `kind=CABLE_TV\|ELECTRICITY` | Billers with products on sale |
| GET | `/catalogue/products` | `serviceType`, `network` (code), `biller` (code) | Products: featured first, then by service, then by price |
| GET | `/catalogue/products/:slug` | — | One product |

A product's `pricing` takes one of two forms:

```json
{ "type": "FIXED", "priceKobo": "105000" }
{ "type": "RANGE", "minKobo": "5000", "maxKobo": "5000000", "stepKobo": "100" }
```

`RANGE` is used for airtime and electricity, where the customer chooses a whole-naira amount.

## Catalogue administration (Phase 4)

Requires a staff role with the permission shown.

Both permissions are **sensitive**, so the staff member must also have two-factor authentication enabled. Staff TOTP arrives in Phase 12; until then these endpoints refuse everyone.

Every change:
- is written to `admin_audit_logs` with before/after values, a `reason` (required, 5–500 characters) and a hashed IP;
- is refused with `422 PRICE_BELOW_COST` if it would sell below the supplier's current cost.

| Method | Path | Permission | Body / query |
|---|---|---|---|
| GET | `/admin/catalogue/products` | `catalogue.manage` | `?serviceType=&status=active\|inactive\|all`. Includes cost, margin, best offer and why a product is not on sale |
| POST | `/admin/catalogue/products` | `catalogue.manage` | `{ providerProductId, name?, description?, slug?, dataVolumeMb?, validityDays?, validityLabel?, pricing, reason }`. The product is created **inactive** |
| PATCH | `/admin/catalogue/products/:id/pricing` | `pricing.manage` | `{ pricing, reason }` |
| PATCH | `/admin/catalogue/products/:id/status` | `catalogue.manage` | `{ isActive?, isFeatured?, sortOrder?, reason }`. Activation needs a valid price |
| GET | `/admin/catalogue/provider-products` | `catalogue.manage` | `?unmapped=true&serviceType=`. Supplier products from the catalogue sync |

`pricing` takes one of three forms:

```json
{ "pricingMode": "COST_PLUS_BPS", "markupBps": 250 }
{ "pricingMode": "FIXED_PRICE", "fixedPriceKobo": "120000" }
{ "pricingMode": "FACE_VALUE", "minAmountKobo": "5000", "maxAmountKobo": "5000000" }
```

- **Cost-plus:** the price is supplier cost + markup, rounded **up** to the whole naira.
- **Fixed price:** if the supplier's cost later rises above a fixed price, the product stops being sold automatically until the price is fixed.
- **Face value:** the customer pays the amount they choose. FluxPay's margin is the supplier's discount.

Other error codes:
- `422 PRODUCT_UNAVAILABLE`: activating a product that can't be priced, or making an active product unsellable.
- `409 CONFLICT`: the slug is taken, or the supplier product is already on the catalogue.
