# Testing

```bash
npm test               # all unit + DB integration tests
npm run test:coverage
npm run check          # lint + typecheck + tests
```

## Layers

| Layer | Tool | Location | Needs credentials |
|---|---|---|---|
| Unit | Vitest | `src/**/*.test.ts` | no |
| DB integrity | Vitest + **PGlite** (Postgres 17 in WASM) with real migrations | `tests/db/*.test.ts` | no |
| DB concurrency | Vitest + Neon **test branch** (`TEST_DATABASE_URL`) | `tests/concurrency/` (Phase 5) | Neon test branch |
| Component | React Testing Library | Phase 3 | no |
| End-to-end | Playwright | `tests/e2e/` (Phase 3) | Firebase emulator / test project |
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
