# FluxPay

**Just Ask. We Handle the Rest.**

FluxPay is an AI-powered digital services marketplace for Nigeria. Customers buy mobile data, airtime, cable TV and electricity by chatting with an assistant (text or voice, English and Hausa), or through ordinary shopping screens.

> **Status:** Phase 1 of 14 (foundation, configuration and database). See [PROJECT_STATUS.md](PROJECT_STATUS.md).
> No external integration is live yet.

## Stack

Next.js 16 (App Router, Node runtime) · React 19 · TypeScript (strict) · Tailwind CSS 4 · Neon PostgreSQL + Drizzle ORM · Firebase Authentication · Paystack · provider-agnostic VTU adapters · Vitest · Playwright.

## Getting started

Requirements: Node.js ≥ 22.12, a Neon project (free plan works).

```bash
npm install
cp .env.example .env.local        # fill DATABASE_URL, DATABASE_URL_UNPOOLED, APP_URL
npm run db:migrate                # applies ./drizzle migrations (review them first)
npm run dev                       # http://localhost:3000
```

Health checks:

- `GET /api/v1/health` — liveness (no DB)
- `GET /api/v1/health/ready` — readiness (DB ping; 503 when unreachable)

## Scripts

| Script | Purpose |
|---|---|
| `npm run dev` | Development server |
| `npm run build` / `npm start` | Production build → standalone Node server |
| `npm run lint` · `npm run typecheck` · `npm test` | Quality gates (`npm run check` runs all three) |
| `npm run db:generate` | Generate a migration from schema changes |
| `npm run db:migrate` | Apply migrations (production needs `-- --confirm-production`) |
| `npm run db:check` | Validate migration history consistency |
| `npm run worker` | Background worker: order reconciliation, payment reconciliation, catalogue sync (`-- --once` for one pass) |
| `npm run vtu:sandbox-check` | Read-only Paybeta sandbox report (never purchases) |
| `npm run vtu:sync` | Load the supplier catalogue into `provider_products` |
| `npm run payments:reconcile` | Re-verify pending wallet-funding payments with Paystack |
| `npm run ledger:verify` | Read-only ledger audit (exits 1 on any discrepancy) |
| `npm run test:e2e` | Playwright end-to-end tests (run `npm run build` first) |

## Documentation

- [Project status](PROJECT_STATUS.md)
- [Architecture](docs/ARCHITECTURE.md)
- [API reference](docs/API.md)
- [VTU supplier: Paybeta](docs/SUPPLIER_PAYBETA.md)
- [Database schema](docs/DATABASE_SCHEMA.md)
- [Environment variables](docs/ENVIRONMENT_VARIABLES.md)
- [Testing](docs/TESTING.md)
- [Implementation assessment](docs/IMPLEMENTATION_ASSESSMENT.md)

## Non-negotiables

- Money is integer **kobo** (`BIGINT` / JS `bigint`). Floats are never used for money.
- Every wallet movement is a balanced, immutable double-entry ledger transaction, enforced by database triggers.
- No demo data: no fake users, balances, orders or statistics, in any environment.
- Integrations are never described as working until tested with real (sandbox) credentials.
