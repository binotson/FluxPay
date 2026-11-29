# FluxPay — Implementation Assessment

_Date: 2026-11-29 · Status: awaiting approval before Phase 1_

> Product renamed from **DataPilot** to **FluxPay**. Tagline retained: _"Just Ask. We Handle the Rest."_

## 1. Repository inspection

| Item | Finding |
|---|---|
| Repository contents | **Empty** — no source, no config, no git history |
| Existing functionality to preserve | None |
| Git | Not initialised (git 2.56 available) |
| Node / npm | Node 22.23.4 / npm 12.2.1 |
| Docker | **Not installed locally** — Dockerfile can be written but not build-tested on this machine |
| OS | Windows 10 (dev only; production target is Linux Node runtime) |

Conclusion: greenfield build. Nothing to migrate, nothing at risk of being overwritten.

## 2. Architecture (proposed)

```
Browser (Next.js App Router, PWA)
  │  Firebase Web SDK → ID token (Authorization: Bearer)
  ▼
/api/v1/* route handlers  ── thin: auth → zod validate → call service → JSON envelope
  ▼
src/server/services/*     ── all business logic (wallet, ledger, orders, quotes, ai, ...)
  │        │
  │        ├─ src/server/integrations/payments/paystack   (PaymentProvider interface)
  │        ├─ src/server/integrations/vtu/vtuagent        (VtuProvider interface)
  │        ├─ src/server/integrations/ai/{anthropic,...}  (AiProvider interface)
  │        └─ src/server/integrations/speech/{stt,tts}    (SpeechProvider interfaces)
  ▼
Drizzle ORM → Neon PostgreSQL (single source of truth)

Worker process (same codebase, `npm run worker`)
  └─ polls `outbox_events` / job table with SELECT … FOR UPDATE SKIP LOCKED
     reconciliation · webhook processing · catalogue sync · notifications · quote expiry
```

### Key technical decisions

1. **DB driver:** `@neondatabase/serverless` **Pool (WebSocket)** or `pg`, _not_ the neon-http driver — the HTTP driver cannot run interactive transactions with `SELECT … FOR UPDATE`, which the wallet engine requires.
2. **Background jobs without new infrastructure:** Postgres-backed queue (outbox + jobs table, `SKIP LOCKED`, retry count, exponential backoff, dead-letter status). No Redis.
3. **Rate limiting without Redis:** Postgres fixed-window counters for sensitive endpoints (auth, payments, purchases, AI). Adequate for launch; revisit if traffic warrants.
4. **AI provider:** adapter interface; Anthropic Claude as default implementation (configurable model via env). The AI layer only ever calls the same services the REST API calls, with the user id taken from the verified token — never from the model.
5. **Money:** `bigint` kobo everywhere; a `Money`/kobo helper using JS `BigInt`; no floats anywhere in financial paths. Zod schemas reject non-integer amounts.

### Ledger model (summary)

Double-entry, append-only. Ledger accounts:

| Account | Type | Purpose |
|---|---|---|
| `customer_wallet:{userId}` | liability | Customer's spendable balance |
| `purchase_escrow` | liability | Funds held while an order is PROCESSING/PENDING |
| `paystack_clearing` | asset | Money collected by Paystack, not yet settled |
| `provider_float:{provider}` | asset | Prepaid balance with VTU supplier |
| `sales_revenue` / `cost_of_sales` | income / expense | Margin recognition |
| `refunds_payable` | liability | Approved but unpaid refunds (if ever needed) |

- `wallets.available_balance` is a **derived cache** updated only inside the same DB transaction that posts ledger entries, guarded by a `CHECK (available_balance >= 0)` and row lock. Reconciliation job verifies cache = Σ entries.
- Ledger entries: `INSERT` only (DB trigger blocks UPDATE/DELETE). Corrections = compensating transactions.
- Each `ledger_transaction` must balance (Σ debits = Σ credits) — enforced in service code **and** a deferred constraint trigger.

### Purchase lifecycle

1. Quote created (price snapshot, destination, expiry ~5 min, bound to user).
2. Explicit confirmation (UI button or AI `confirm_purchase` with a single-use confirmation token bound to quote + user + action hash).
3. **DB tx #1:** lock wallet → debit wallet → credit escrow → create order (PROCESSING) with a provider reference generated once → outbox event. Commit.
4. Provider call **outside** any lock.
5. **DB tx #2:** success → escrow → revenue/cost; failure (definitive) → escrow → wallet (refund); timeout/unknown → `PENDING` / `RECONCILIATION_REQUIRED`, funds stay in escrow, worker re-queries status with the **same** reference. Never auto-retry a purchase; never auto-refund an unresolved one.

## 3. Phase plan (order unchanged from spec)

| # | Phase | Done when |
|---|---|---|
| 1 | Foundation: Next.js + TS strict + Tailwind + shadcn, env validation, Drizzle schema + migrations, health check, lint/test tooling, git | build + typecheck + migration applies to Neon |
| 2 | Firebase Auth + user sync + RBAC | token verification tests, role tests |
| 3 | Design system + dashboard shell (real empty states) | responsive, light/dark |
| 4 | Catalogue tables + admin price overrides | catalogue read API |
| 5 | Wallet + ledger | concurrency + balance-invariant tests pass |
| 6 | Paystack | signature, duplicate-webhook, verify tests pass (sandbox) |
| 7 | VTU adapter | adapter contract tests; live sandbox test if credentials |
| 8 | Orders, refunds, reconciliation worker | pending/failed/uncertain scenarios pass |
| 9 | AI assistant + tools | authorization, confirmation, replay tests |
| 10 | Voice | STT/TTS adapters, fallback, Hausa quality evaluated |
| 11 | Analytics + rewards | — |
| 12 | Admin + reseller foundation | permission tests |
| 13 | Security hardening + full test matrix | 27 mandatory tests |
| 14 | Docker, deployment docs, runbooks | production build |

## 4. Credentials & external requirements

| Service | Needed | Needed by phase | Notes |
|---|---|---|---|
| Neon | `DATABASE_URL` (pooled), `DATABASE_URL_UNPOOLED` for **dev**, plus a separate **test branch** | 1 | Concurrency tests need a real Postgres, not mocks |
| Firebase | Web config (API key, auth domain, project id) + service-account (client email, private key) | 2 | Separate dev and prod projects |
| Firebase MFA (admin) | Upgrade to **Identity Platform** for TOTP/SMS MFA | 12 | Free tier exists; SMS has per-message cost |
| Firebase phone verification | SMS billing | optional | Paid per SMS |
| Paystack | Test secret + public key | 6 | Webhook signature uses the **secret key** (HMAC-SHA512); a separate `PAYSTACK_WEBHOOK_SECRET` is not needed — will drop from `.env.example` unless you know otherwise |
| VTUAgent | API documentation, sandbox base URL + key, commercial agreement | 7 | **I don't have their API spec.** I will not guess endpoints; I'll build the adapter interface and contract tests, and need the official docs to implement it |
| AI provider | API key (Anthropic recommended) | 9 | Costs per token; usage tracked in `ai_usage` |
| Speech-to-text | Provider with verified Hausa support | 10 | Browser Web Speech API Hausa support is unreliable; candidates must be benchmarked on real Hausa audio before committing |
| Text-to-speech | Provider with Hausa voice | 10 | Hausa TTS options are limited; quality must be tested |
| Error monitoring | e.g. Sentry DSN (optional) | 14 | Free tier available |
| Email for notifications | Transactional email provider (optional) | 11 | Not in your spec; in-app notifications only unless approved |

## 5. Risks

1. **VTUAgent unknowns** — API stability, sandbox availability, status-query support and webhook signing determine how safe reconciliation can be. Biggest commercial/technical risk.
2. **Hausa voice quality** — may not meet a usable bar with available providers; voice could launch English-first with Hausa text.
3. **Serverless vs. long-running worker** — reconciliation needs a persistent worker or a scheduled trigger. A host that only runs request handlers (no worker) would need an external cron hitting a protected endpoint.
4. **No local Docker** — Dockerfile will be validated in CI (GitHub Actions) or on the deploy host, not locally.
5. **Regulatory** — holding customer wallet balances in Nigeria may carry CBN / licensing implications; worth confirming with counsel before live launch (not a code issue, but a launch blocker).
6. **Scope** — the full spec is several months of work for a team. I'll deliver it phase by phase with tests, not as one drop.

## 6. Decisions needed from you

1. Approve Postgres-backed job queue + rate limiting (no Redis).
2. Approve Anthropic Claude as the default AI adapter.
3. Confirm Paystack webhook verification via secret key (drop `PAYSTACK_WEBHOOK_SECRET`).
4. Provide Neon dev + test connection strings to begin Phase 1 (Phase 1 scaffolding can start without them; migrations can't be applied until they exist).
