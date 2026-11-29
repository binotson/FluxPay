# Testing

```bash
npm test               # all unit + DB integration tests
npm run test:coverage
npm run check          # lint + typecheck + tests
npm run build && npm run test:e2e   # Playwright against the production build
npm run test:emulator  # Firebase Auth emulator tests (needs Java 11+)
```

First-time Playwright setup: `npx playwright install chromium`.

## Layers

| Layer | Tool | Location | Needs credentials |
|---|---|---|---|
| Unit | Vitest | `src/**/*.test.ts` | no |
| DB integrity | Vitest + **PGlite** (Postgres 17 in WASM) with real migrations | `tests/db/*.test.ts` | no |
| DB concurrency | Vitest + Neon **test branch** (`TEST_DATABASE_URL`) | `tests/concurrency/` (Phase 5) | Neon test branch |
| Component | React Testing Library + jsdom (`// @vitest-environment jsdom`) | `src/**/*.test.tsx` | no |
| End-to-end | Playwright (desktop + mobile Chromium) | `tests/e2e/` | no for public pages; Firebase emulator for signed-in flows |
| Integration sandbox | Paystack test mode, VTU sandbox | Phases 6–7 | sandbox keys |

## Why PGlite, embedded PostgreSQL and a Neon test branch

PGlite runs the exact production migrations, including the triggers, constraints and deferred checks. It needs no network and costs nothing.

It is a **single connection**, though, so it can't prove behaviour under concurrency. The concurrency tests (`tests/concurrency/`) need a real multi-connection PostgreSQL:
- **By default:** a local PostgreSQL 17 started by the `embedded-postgres` dev dependency. It is free and needs no service or network. It uses a temporary directory and UTF-8 encoding to match Neon.
- **With `TEST_DATABASE_URL` set (a Neon test branch):** a fresh, uniquely named database is created on that server for each run, then dropped. Never point this at production.

## Fixtures policy

- Test fixtures exist only inside test files. Emails use the reserved `.invalid` TLD.
- No seed script creates users, balances, payments or orders in any database.
- External APIs are mocked only in automated tests, and mocked responses are labelled as simulated.

## Phase 1 coverage

58 tests:
- money parsing and formatting, basis-point arithmetic;
- masking;
- environment validation, including production strictness and secret non-disclosure;
- log redaction;
- 22 database integrity tests (see PROJECT_STATUS.md).

## Phase 3 coverage

- **Dashboard read models (PGlite):**
  - real zero balance for new accounts;
  - balance read from the ledger;
  - own orders only, newest first, destinations masked;
  - unread in-app notifications only;
  - wallet activity scoped to the user's own ledger account.
- **Components:**
  - dashboard and wallet empty states;
  - order list and customer-facing statuses (internal states never shown);
  - funding button disabled until Paystack;
  - frozen-wallet notice.
- **Theme:**
  - provider: system default, explicit choice, device changes, invalid or blocked storage;
  - pre-paint script.
- **E2E (public):**
  - landing content and links;
  - security headers;
  - no horizontal scroll at 360px;
  - system and explicit dark mode, including no flash on reload;
  - `/overview`, `/wallet` and `/account` redirect to sign-in;
  - a forged cookie never shows account data;
  - auth form labels and links.
- **Not yet automated:** signed-in E2E (register → dashboard). It needs the Firebase Auth emulator, which needs Java, or a Firebase test project.

## Phase 5 coverage

- **Wallet and ledger on PGlite:**
  - posting rules;
  - seeded chart of accounts;
  - exactly-once funding, and only for verified payments;
  - frozen-wallet rules;
  - hold, settle and reverse, with balances, idempotency and mutual exclusion;
  - insufficient funds posts nothing;
  - zero-cost and loss settlements;
  - amount and owner taken from the order;
  - the verifier passes on a clean ledger and detects tampering.
- **Migration 0004 upgrade:** applied to a database with existing history. It backfills the sequence, re-enables the guards and continues the sequence.
- **Concurrency (real PostgreSQL 17, 20-connection pool):**
  - 20 simultaneous ₦1,000 purchases against ₦7,500 → exactly 7 succeed;
  - the same order held 10× → charged once;
  - one payment credited 10× → credited once;
  - settle and reverse races on 12 orders → each settled XOR reversed;
  - 200 mixed operations across 6 users → balances match expectations, never negative, verifier clean.

  The suite passed 5 consecutive runs.

## Phase 6 coverage (Paystack: **simulated** gateway, no real Paystack calls)

- **Adapter** (21 tests, simulated HTTP shaped like Paystack's documented API):
  - request shape, with integer kobo and Bearer secret;
  - status mapping;
  - error classification (404, 401, 400, 429, 5xx, network);
  - malformed references never sent;
  - float amounts rejected;
  - card, authorization and customer data redacted;
  - HMAC-SHA512 signature: valid, case-insensitive, missing, malformed, wrong key, tampered, trailing byte, unconfigured;
  - dedupe key.
- **Funding API** (17 tests, PGlite):
  - auth and verified-email gate;
  - strict amount validation;
  - frozen wallet; gateway unconfigured or down;
  - pending, then success with fee posting (wallet full amount, clearing net, fees expense);
  - idempotent confirm;
  - failed payments; amount and currency mismatch never credited;
  - gateway unreachable; test/live mismatch;
  - other users' payments hidden;
  - webhook: bad signature stores nothing; the body amount is ignored in favour of verify; duplicates; other events; foreign references; retry after outage;
  - reconciliation: credits paid, leaves recent, expires old unpaid;
  - ledger clean.
- **Concurrency** (real PostgreSQL): 8 payments, each hit by 3 webhooks + 3 redirects + 2 reconcilers at once → exactly 8 credits and 8 webhook rows. 3 consecutive runs.
- **Funding dialog** (7 component tests):
  - naira parsing and limits;
  - unavailable reasons;
  - kobo-string request and redirect to checkout;
  - client-side validation and server error display.
- **Not yet verified against real Paystack:** this needs `sk_test_…`/`pk_test_…` keys and a reachable webhook URL.

## Phase 7 coverage (Paybeta: **simulated** HTTP, no real Paybeta calls)

- **Adapter** (34 tests; responses shaped after Paybeta's documented examples):
  - money conversion (naira to kobo, whole-naira requests, decimals in responses);
  - phone formatting;
  - live/test detection;
  - `P-API-KEY` auth;
  - the exact request body for each of the 4 purchase types;
  - malformed purchases never sent;
  - outcome mapping: successful, pending, failed (including supplier balance and validation), and UNKNOWN for 5xx, 429, HTML, unreadable, unknown status, success on non-2xx, reference mismatch, network or timeout;
  - query codes 00/01/02/99, and UNKNOWN without a code;
  - catalogue for every category, including the bundle-list GET→POST fallback, unknown providers, DisCos without a slug, and a failed category reported as incomplete;
  - validation, including `minimuVendAmount`;
  - webhook HMAC-SHA256 over `data.reference`: valid, uppercase, missing, malformed, wrong key, other reference, bad JSON, separate secret;
  - tokens and vouchers never stored.
- **Sync and webhooks** (10 tests, PGlite, simulated supplier):
  - creates the supplier, networks, billers and supplier products;
  - idempotent, and reports cost changes;
  - staff edits preserved;
  - dropped products made unavailable only in completely fetched categories;
  - a supplier outage writes nothing;
  - end to end: synced product → admin pricing and activation → public catalogue, with no supplier data leaked;
  - webhook stored once without tokens; a status change is stored separately; forged or unsigned → 401, nothing stored; unconfigured → 503.
- **Environment:** the live supplier URL is refused outside production, and production requires it.
- **Not yet verified against Paybeta itself:** this needs a sandbox key. Run `npm run vtu:sandbox-check`.
