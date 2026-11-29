# FluxPay — Project Status

_Last updated: 2026-11-29_

## Current phase

**Phase 1: Foundation, configuration and database. Code complete.**
Not yet applied to a real Neon database, because no credentials have been provided (see Blockers).

## Decisions (approved 2026-11-29, zero-budget constraint)

| Decision | Choice |
|---|---|
| Background jobs | Postgres outbox/job table (`SKIP LOCKED`). No Redis. Low polling frequency or cron trigger, to respect Neon free-tier compute hours |
| Rate limiting | Postgres fixed-window buckets (`rate_limit_buckets`). No Redis |
| AI provider | Adapter interface. Free tier (Gemini / Groq) for development only, with **no real customer data** sent on free tiers. Paid provider before launch |
| Paystack webhooks | Verified with HMAC-SHA512 using `PAYSTACK_SECRET_KEY`; no separate webhook secret |
| Admin MFA | App-level TOTP (free) instead of Firebase Identity Platform MFA |
| Phone verification | Deferred (Firebase SMS is paid) |
| Voice (initial) | Browser Web Speech API with typed fallback. Hausa quality to be measured |

## Completed

### Phase 1
- Next.js 16.4 App Router project, TypeScript strict, Tailwind 4, ESLint; `output: "standalone"` Node server.
- Git repository initialised (`main`).
- Server environment validation (`src/server/config/env.ts`, Zod):
  - Runs at server start (`src/instrumentation.ts`). The process exits in production if config is invalid.
  - Production requires every integration credential.
  - Live Paystack keys are rejected outside production, and test keys are rejected in production.
  - Error messages never contain secret values.
- **Database schema (46 tables, Drizzle)** in `src/server/db/schema/`, with migrations in `./drizzle`:
  - `0000_initial_schema.sql`: tables, enums, FKs, unique, check and partial indexes.
  - `0001_ledger_integrity.sql`: DB-enforced financial rules:
    - append-only ledger, order events, audit logs and reward journal;
    - balanced transactions checked at COMMIT;
    - balance cache maintained only by entry triggers, with row locks;
    - non-negative customer wallets;
    - wallet ↔ account binding;
    - currency consistency;
    - exactly-once wallet funding per payment;
    - one hold, settlement and reversal per order.
- Database client: node-postgres Pool (supports interactive transactions and `FOR UPDATE`).
- DB error classifier mapping trigger and constraint errors to domain codes (`INSUFFICIENT_FUNDS`, `LEDGER_UNBALANCED`, …).
- Money library (`src/lib/money.ts`): bigint kobo, decimal-string parsing, basis points, formatting.
- Masking helpers (phone, meter/smartcard, email) and a structured JSON logger with secret redaction.
- `/api/v1` JSON envelope + `ApiError`; `GET /api/v1/health` (liveness) and `GET /api/v1/health/ready` (DB readiness).
- Baseline security headers (nosniff, frame DENY, referrer policy, permissions policy, HSTS in production); `X-Powered-By` removed.
- Migration script with a production safety flag (`--confirm-production`); never run automatically.
- `.env.example` and documentation.

## Tests performed (Phase 1)

| Check | Result |
|---|---|
| `npm run lint` | ✅ pass |
| `npm run typecheck` | ✅ pass |
| `npm test` | ✅ **58/58 pass** (5 files) |
| `npm run build` | ✅ pass |
| Server smoke test | ✅ `/health` 200 with security headers; `/health/ready` 503 when DB unreachable; startup with missing env logs variable names only |

DB integrity tests run on **PGlite** (real Postgres 17 in WASM) with the production migrations applied. They cover:
- balanced posting;
- unbalanced, single-entry and empty transactions rejected;
- overdraft rejected;
- currency mismatch;
- duplicate references;
- UPDATE, DELETE and TRUNCATE blocked;
- direct balance edits blocked;
- forged opening balance blocked;
- compensating reversal allowed exactly once;
- exactly-once funding;
- webhook dedupe;
- wallet binding guards;
- unique Firebase UID and case-insensitive email;
- role defaults to CUSTOMER.

## Blockers

| Blocker | Needed for |
|---|---|
| Neon `DATABASE_URL` + `DATABASE_URL_UNPOOLED` (dev branch) | Applying migrations to a real database |
| Neon **test** branch URL (`TEST_DATABASE_URL`) | Concurrency tests (PGlite is single-connection) |
| Firebase dev project (web config + service account) | Phase 2 |

## Known issues / notes

- The home page is still the Next.js scaffold. It is replaced in Phase 3 (design system).
- Docker is not installed on the development machine. The Dockerfile (Phase 14) will be verified in CI.
- Playwright is not installed yet. It is added in Phase 3 when there is UI to test.
- `reward_accounts.points_balance` is not yet trigger-maintained (Phase 11).
- Reference data (service categories, networks, billers, admin roles/permissions) is not seeded yet. It arrives with the phases that use it, and catalogue data comes from the supplier API, never invented.

## Remaining phases

2 Firebase auth & users · 3 Design system & dashboard · 4 Marketplace catalogue · 5 Wallet & ledger services · 6 Paystack · 7 VTU provider · 8 Orders/refunds/reconciliation · 9 AI assistant · 10 Voice · 11 Analytics & rewards · 12 Admin & resellers · 13 Security & full test matrix · 14 Deployment & docs

## Next phase

**Phase 2: Firebase authentication and user management.**
- Firebase Admin token verification;
- user sync to Postgres on first sign-in (wallet and ledger account created atomically);
- RBAC middleware;
- registration, login, Google sign-in, email verification and password reset;
- profile management and account deletion requests;
- tests for unauthorised and cross-user access.
