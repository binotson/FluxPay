# Architecture

```
Browser (Next.js App Router, PWA)
  │  Firebase Web SDK → ID token (Authorization: Bearer …)
  ▼
src/app/api/v1/**/route.ts   thin handlers: authenticate → validate (Zod) → call service → JSON envelope
  ▼
src/server/services/*        business logic (wallet, ledger, orders, quotes, ai, …)          [Phase 2+]
  │
  ├─ src/server/integrations/payments/*   PaymentProvider  (Paystack)                     [Phase 6]
  ├─ src/server/integrations/vtu/*        VtuProvider      (VTUAgent, …)                  [Phase 7]
  ├─ src/server/integrations/ai/*         AiProvider       (configurable)                 [Phase 9]
  └─ src/server/integrations/speech/*     SttProvider / TtsProvider                       [Phase 10]
  ▼
src/server/db                Drizzle ORM → node-postgres Pool → Neon PostgreSQL

Worker (same codebase, separate process)                                                  [Phase 8]
  claims outbox_events with SELECT … FOR UPDATE SKIP LOCKED:
  reconciliation · webhook processing · catalogue sync · notifications · quote expiry
```

## Directory layout

```
src/
  app/                    routes (UI + /api/v1 route handlers)
  instrumentation.ts      startup env validation
  lib/                    isomorphic utilities (money, masking): no secrets, no DB
  server/                 server-only code (imports "server-only" where applicable)
    config/env.ts         validated environment
    db/                   client, schema, error mapping
    http/                 API envelope / errors
    observability/        logger
drizzle/                  SQL migrations (generated + custom integrity triggers)
scripts/                  migrate, build helpers
tests/                    DB integration tests (PGlite), later e2e
docs/                     documentation
```

## Principles

1. **Route handlers stay thin.** All rules live in services, which the REST API and AI tools share. The AI never gets a privileged path.
2. **Identity comes from the verified token only.** User ids are never read from request bodies.
3. **Financial invariants are enforced twice:** in service code (clear errors) and in the database (no bypass).
4. **Money moves only through ledger postings**, in a fixed lock order: customer wallet → escrow → system accounts. Operations are idempotent and lock the order or payment row first (see DATABASE_SCHEMA.md, Ledger services).
5. **No external calls inside DB transactions.** The purchase flow is:
   1. Short transaction: hold the funds and create the order.
   2. Call the provider.
   3. Short transaction: settle or reverse.
   Uncertain outcomes go to `PENDING` / `RECONCILIATION_REQUIRED` and are never auto-retried or auto-refunded.
6. **Transactional outbox.** Side effects (notifications, provider submissions, reconciliation) are queued in the same transaction as the state change.
7. **Vendor-neutral deployment.** A standalone Node server (`output: "standalone"`), with configuration only via environment variables.

## Runtime notes

- DB driver: `pg` Pool against Neon's pooled endpoint. It supports interactive transactions and row locks. Migrations use the unpooled endpoint.
- Next.js 16 with Cache Components. API handlers call `connection()` so they are always request-time. Financial data is never cached.
