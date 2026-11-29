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

## Purchases and the worker (Phase 8)

1. **Quote:** price the product, verify the smartcard or meter, and hold the price for 5 minutes.
2. **Confirm** (with an idempotency key), in one transaction:
   - set the order to `PROCESSING`;
   - move the funds from the wallet to escrow;
   - create a supplier attempt with a supplier reference that never changes.
3. **Call the supplier outside any transaction,** then apply the outcome:
   - **delivered:** settle at the supplier's actual charge;
   - **confirmed failure:** reverse to the wallet;
   - **anything else:** `PENDING`.
4. **Worker** (`npm run worker`, or `--once` from cron; Postgres only):
   - expires quotes;
   - turns supplier webhooks into an immediate status query;
   - claims due attempts with `FOR UPDATE SKIP LOCKED` plus a lease, and queries the supplier with the original reference;
   - re-checks at 2, 3, 5, 10, 15, 30, 60, 120, 240 and 360 minutes, then every 6 hours;
   - after 10 inconclusive checks, flags `RECONCILIATION_REQUIRED` and creates a `reconciliation_records` row;
   - every 10 minutes, reconciles wallet-funding payments;
   - every 6 hours, syncs the catalogue (advisory lock).
5. **Two rules hold throughout:** a purchase is never re-sent, and money is never returned on a guess. Supplier "not found" counts as failure only 10 minutes after submission.

## Assistant (Phase 9)

- **`LlmProvider` adapters** (`src/server/integrations/ai/`):
  - **Anthropic**, via the official SDK. Default `claude-opus-5-5` at effort `low`. The frozen system prompt has a cache breakpoint (the tools are cached with it), tool schemas are strict, and server-side refusal fallback is `"default"`.
  - **OpenAI-compatible**, for free development tiers.
- **One provider-neutral agent loop** (`src/server/services/assistant/`):
  - at most 6 tool rounds per reply;
  - earlier turns are sent as text only, and inside a turn the provider's content is replayed unchanged (Anthropic thinking blocks are conversation-bound);
  - token usage and estimated cost go to `ai_usage`.
- **Money boundary:** the model prepares; only the user's tap pays. The tap goes through `ai_action_confirmations`: single-use, hashed token, bound to the user and the payload hash, with the same expiry as the quote. Payment then runs through `confirmOrder` with a derived idempotency key.

## Voice (Phase 10)

- **Recording, in the browser:** `MediaRecorder` captures up to 30 s. The recording is decoded and resampled to **16 kHz mono 16-bit WAV** (`src/lib/voice/wav.ts`), and silence isn't uploaded.
- **Transcription, on the server:** `POST /assistant/transcribe` passes the WAV to the `SpeechTranscriber` adapter. Today that is `OpenAiCompatibleTranscriber`, which sends Gemini `input_audio` with a fixed prompt. Browser speech recognition was not used: it is Chrome-only and has no Hausa.
- **Review before sending:** the transcript only fills the message box. The user checks it (the hint asks them to check numbers in particular), edits if needed, and taps Send. The message then goes through the same assistant pipeline, with `channel: AI_VOICE` and the raw transcript stored in `ai_messages.transcript`. **Voice adds no new way to spend money:** purchases still need the Pay tap on the card.
- **Privacy:** audio is never stored or logged. On the free tier, only test audio may be used, the same rule as for the text model.
- **Read aloud:** the browser's own `speechSynthesis`, offered only when the device supports it. Nothing is sent anywhere.
