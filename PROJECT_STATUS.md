# FluxPay — Project Status

_Last updated: 2026-11-29_

## Current phase

**Phase 3: Design system and dashboard shell. Code complete.**
- Public pages are verified end-to-end on desktop and mobile Chromium, in light and dark mode.
- Signed-in pages are verified with component tests, database tests and a visual check.
- The signed-in flow has **not** been run end-to-end, because that needs Firebase credentials or the emulator (see Blockers).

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

### Phase 2
- Identity provider interface (`src/server/auth/identity-provider.ts`) with a Firebase Admin implementation (`firebase-identity.ts`). It supports the local Auth emulator (forbidden in production).
- Session flow: `POST /api/v1/auth/session` exchanges a fresh Firebase ID token for an HttpOnly session cookie.
  - Production uses `__Host-fluxpay_session`; the lifetime is `SESSION_MAX_AGE_DAYS` (default 5).
  - Only an HMAC of each cookie is stored server-side (`user_sessions`), so sessions can be listed and revoked.
  - `DELETE` signs out; `{ "allDevices": true }` revokes all sessions and the Firebase refresh tokens.
- First sign-in creates, in one transaction: user, wallet ledger account, wallet, preferences, notification preferences, reward account and optional referral. It is safe under concurrent first sign-ins.
  - Role is always `CUSTOMER`, never taken from a token or body.
- `authedRoute` / `publicRoute` wrappers handle these concerns in order: authentication (cookie or Bearer), CSRF same-origin check for cookie sessions, account status, RBAC, verified-email gate for financial actions, and safe error envelopes with `x-request-id`.
- RBAC: role → permission matrix in code. Sensitive staff permissions are blocked until staff TOTP MFA arrives (Phase 12).
- Postgres fixed-window rate limits on sign-in and on verification refresh.
- `GET`/`PATCH /api/v1/me`: strict schema, so role/status/email/ids are rejected. `POST /api/v1/me/email-verification` re-reads the status from Firebase. `POST`/`DELETE /api/v1/me/deletion-request`.
- UI (in-memory Firebase client persistence; the server cookie is the source of truth):
  - `/login`, `/register`, `/forgot-password` and `/verify-email`, with Google sign-in;
  - `/account` (profile, sign out everywhere, deletion request);
  - an error boundary for signed-in pages.
- `src/proxy.ts`: optimistic redirect to `/login?next=…` when no session cookie is present. Real checks always happen server-side.

### Phase 3
- **Design system:**
  - shadcn/ui-compatible tokens (`components.json`, `src/components/ui/*`: button, card, badge, input/select/label, dropdown menu, skeleton, empty state, logo);
  - Radix primitives, `cva`, `cn()`;
  - full light and dark palettes;
  - class-based dark mode with a pre-paint script (no flash);
  - reduced-motion support and visible focus rings.
- **Theme:** system/light/dark picker on every screen. It is stored per device; for signed-in users it is also saved to `user_preferences.theme` and applied when the shell loads.
- **Signed-in app shell** (`src/app/(app)/layout.tsx`):
  - sidebar on desktop, bottom tab bar on mobile, skip link;
  - user menu (account, sign out) and theme toggle, streamed in.
  - Navigation lists only screens that exist (Overview, Wallet, Account).
- **`/overview` dashboard**, with real data only:
  - wallet balance from the ledger;
  - reward points;
  - last 5 orders, with masked destinations and customer-facing statuses;
  - email-verification prompt.
- **`/wallet`:**
  - balance;
  - ledger activity (money in/out, running balance);
  - explanation of the ledger.
- **Real empty states** where there is no data.
- **Not yet active, shown as "coming soon" (never faked):**
  - wallet funding, which arrives with Paystack in Phase 6;
  - the four service tiles;
  - the assistant.
- **Dashboard read service** (`src/server/services/dashboard/`). Every query is scoped to the session user.
- **New landing page.** It describes only real or planned behaviour: no statistics, testimonials or partner names. The auth screens were restyled.
- After sign-in, users now go to `/overview` instead of `/account`.
- **Fixed:** the app shell's error handling swallowed Next.js's internal prerender signal. It now uses `unstable_rethrow`.

## Tests performed (Phase 3)

| Check | Result |
|---|---|
| `npm run lint` | ✅ pass |
| `npm run typecheck` | ✅ pass |
| `npm test` | ✅ **144 pass, 4 skipped** (Firebase emulator tests: Java is not installed) |
| `npm run build` | ✅ pass |
| `npm run test:e2e` (Playwright, production build) | ✅ **26/26 pass** (13 scenarios × desktop + mobile) |
| Visual check | ✅ landing, auth, shell, dashboard and wallet, in light and dark, at 1366px and 390px |

The new tests are listed in `docs/TESTING.md`.

## Tests performed (Phase 2)

| Check | Result |
|---|---|
| `npm run lint` | ✅ pass |
| `npm run typecheck` | ✅ pass |
| `npm test` | ✅ **117 pass, 4 skipped** (the 4 skipped are Firebase emulator tests: Java is not installed) |
| `npm run build` | ✅ pass |
| Localhost smoke test | ✅ see below |

The localhost smoke test ran the standalone server on `http://localhost:3000`, against a local PGlite socket server with all migrations applied:
- every page returned 200;
- `/health/ready` reported the database as up;
- `/account` without a cookie redirected (307) to `/login?next=%2Faccount`;
- `/api/v1/me` without a session returned 401;
- a cross-origin `POST /auth/session` returned 403;
- a malformed token returned 400;
- with Firebase unconfigured, a well-formed token returned 503 `SERVICE_UNAVAILABLE` and no secrets were logged.

The API tests cover:
- registration and sign-in;
- cookie and Bearer authentication;
- CSRF;
- suspended accounts;
- strict `PATCH` (role escalation rejected);
- cross-user isolation;
- sign-out and revoke-all;
- referral rules;
- email verification refresh;
- deletion requests;
- the RBAC matrix and wrapper enforcement.

Fixed during verification:
- test helper handler type (typecheck);
- the logger's `new Date()` triggering a Cache Components prerender error on `/account` (it now uses `performance.timeOrigin + performance.now()`).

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
| Firebase dev project (web config + service account) | Real sign-in on localhost and in production (Phase 2 code is ready) |
| Java (JDK 11+) on the dev machine | Firebase Auth emulator tests and signed-in E2E (register → dashboard) |

## Known issues / notes

- Firebase emulator tests are skipped when the emulator is not running.
- Docker is not installed on the development machine. The Dockerfile (Phase 14) will be verified in CI.
- Playwright needs a one-time `npx playwright install chromium`.
- The inline theme script will need a CSP hash when the Content-Security-Policy is added (Phase 13).
- `reward_accounts.points_balance` is not yet trigger-maintained (Phase 11).
- Reference data (service categories, networks, billers, admin roles/permissions) is not seeded yet. It arrives with the phases that use it, and catalogue data comes from the supplier API, never invented.

## Remaining phases

4 Marketplace catalogue · 5 Wallet & ledger services · 6 Paystack · 7 VTU provider · 8 Orders/refunds/reconciliation · 9 AI assistant · 10 Voice · 11 Analytics & rewards · 12 Admin & resellers · 13 Security & full test matrix · 14 Deployment & docs

## Next phase

**Phase 4: Marketplace catalogue.**
- Catalogue tables: service categories, networks, billers, products;
- admin price overrides;
- the catalogue read API.

Real catalogue data needs the VTU supplier's API (Phase 7); no products will be invented.
