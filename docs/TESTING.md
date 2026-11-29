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

## Why PGlite and a Neon test branch

PGlite runs the exact production migrations, including the triggers, constraints and deferred checks. It needs no network and costs nothing.

It is a **single connection**, though, so it can't prove behaviour under concurrency. Tests for concurrent wallet purchases and double-spend races run against a dedicated Neon test branch that is reset between runs. Never point these tests at production.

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
