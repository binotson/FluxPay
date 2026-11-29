# Environment Variables

Validated by `src/server/config/env.ts` at server start. Invalid configuration:
- is logged with **variable names only**, never values;
- in production, makes the process exit.

| Variable | Required | Phase | Notes |
|---|---|---|---|
| `APP_ENV` | yes | 1 | `development` \| `test` \| `staging` \| `production` |
| `APP_URL` | yes | 1 | Public base URL. Production: https, not localhost |
| `LOG_LEVEL` | no | 1 | default `info` |
| `DATABASE_URL` | yes | 1 | Neon **pooled** connection string |
| `DATABASE_URL_UNPOOLED` | prod | 1 | Neon direct connection, used for migrations |
| `DATABASE_POOL_MAX` | no | 1 | default 10 |
| `TEST_DATABASE_URL` | tests | 1 | Separate Neon **test** branch, for concurrency tests only |
| `NEXT_PUBLIC_FIREBASE_API_KEY` | yes (client) | 2 | Public web config |
| `NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN` | yes (client) | 2 | |
| `NEXT_PUBLIC_FIREBASE_PROJECT_ID` | yes (client) | 2 | |
| `FIREBASE_PROJECT_ID` | prod | 2 | Admin SDK |
| `FIREBASE_CLIENT_EMAIL` | prod | 2 | Admin SDK |
| `FIREBASE_PRIVATE_KEY` | prod | 2 | Only the `private_key` value: from `-----BEGIN PRIVATE KEY-----` to `-----END PRIVATE KEY-----`, keeping the `\n` escapes, wrapped in double quotes in `.env.local`. **Do not** copy the JSON's `: "` or `",`. Validated at startup. **Secret** |
| `SESSION_MAX_AGE_DAYS` | no | 2 | Session cookie lifetime, 1–14 days. Default 5 |
| `FIREBASE_AUTH_EMULATOR_HOST` | dev/test only | 2 | e.g. `127.0.0.1:9099`. The server uses the local Auth emulator. **Rejected in production** |
| `NEXT_PUBLIC_FIREBASE_AUTH_EMULATOR_HOST` | dev only | 2 | The browser client connects to the Auth emulator. Never set it in production builds |
| `PAYSTACK_SECRET_KEY` | prod | 6 | `sk_test_` outside production, `sk_live_` in production (enforced). Also verifies webhook signatures. **Secret** |
| `PAYSTACK_PUBLIC_KEY` | prod | 6 | |
| `VTU_PROVIDER` | no | 7 | Supplier adapter. Default `paybeta` |
| `VTU_PROVIDER_API_KEY` | prod | 7 | Paybeta key, sent as `P-API-KEY`. **Secret** |
| `VTU_PROVIDER_BASE_URL` | prod | 7 | `https://api.sandbox.paybeta.ng`. The live `https://api.paybeta.ng` is allowed only in production, and production requires it |
| `VTU_WEBHOOK_SECRET` | no | 7 | Webhook HMAC secret if it differs from the API key. **Secret** |
| `AI_PROVIDER` | for the assistant | 9 | `anthropic` (Claude, official SDK) or `openai_compatible` (e.g. Gemini or Groq free tiers) |
| `AI_PROVIDER_API_KEY` | for the assistant | 9 | **Secret** |
| `AI_PROVIDER_MODEL` | openai_compatible | 9 | Anthropic default: `claude-opus-5-5` |
| `AI_PROVIDER_BASE_URL` | openai_compatible | 9 | e.g. `https://generativelanguage.googleapis.com/v1beta/openai`; https only |
| `AI_PROVIDER_TIER` | no | 9 | `free` (development only; never real customer data) or `paid`. **Production requires `paid`** |
| `AI_DAILY_MESSAGE_LIMIT` | no | 9 | Assistant messages per user per 24 hours (the same cap applies to voice transcriptions). Default 100 |
| `VOICE_INPUT` | no | 10 | `on` (default) or `off`. Voice needs `AI_PROVIDER=openai_compatible` with a provider that accepts audio (verified: Gemini). With Anthropic the microphone is hidden |
| `VOICE_TRANSCRIBE_MODEL` | no | 10 | Model for transcription; defaults to `AI_PROVIDER_MODEL`. (`gemini-3.5-transcribe` rejects instructions; use a chat model) |
| `FIELD_ENCRYPTION_KEY` | prod (and for electricity in dev) | 1 | 32 bytes, base64. Encrypts electricity tokens (AES-256-GCM, bound to the order) and MFA secrets. Electricity purchases are refused without it. **Secret** |
| `HASH_SECRET` | prod | 1 | ≥ 32 chars. Hashes IPs and tokens before storage. **Secret** |

Changes from the original spec list:
- `PAYSTACK_WEBHOOK_SECRET` was removed, because Paystack signs webhooks with the secret key.
- Speech keys (`SPEECH_TO_TEXT_API_KEY`, `TEXT_TO_SPEECH_API_KEY`) are added in Phase 10, and only if a paid speech provider is selected.

## Rules

- Real values go in `.env.local` (git-ignored) or the hosting platform's secret store. Only `.env.example` is committed.
- Use separate Firebase projects, Neon branches and Paystack modes for development, staging and production.
- Never prefix a secret with `NEXT_PUBLIC_`. Those values are bundled into the browser.

## Paystack setup (Phase 6)

1. Put the **test** keys in `.env.local`: `PAYSTACK_SECRET_KEY=sk_test_…` and `PAYSTACK_PUBLIC_KEY=pk_test_…`. Live keys are refused outside `APP_ENV=production`.
2. In the Paystack dashboard (Settings → API Keys & Webhooks), set the **Webhook URL** to `<APP_URL>/api/v1/webhooks/paystack`. Paystack must be able to reach it, so for local testing expose localhost with a tunnel.
3. The callback URL is sent with each transaction (`<APP_URL>/wallet/funding/complete`). There's nothing to set in the dashboard for it.
4. Payments are recorded with the key's mode (`TEST`/`LIVE`) and are never verified across modes.
5. Run `npm run payments:reconcile` periodically (the Phase 8 worker will schedule it). It credits payments whose webhook was lost and expires unpaid ones after 48 hours.

## Paybeta setup (Phase 7)

See [SUPPLIER_PAYBETA.md](SUPPLIER_PAYBETA.md). In short:
1. Set the sandbox key and URL.
2. Run `npm run vtu:sandbox-check` (read-only).
3. Run `npm run vtu:sync`.
4. Set the Paybeta console webhook URL to `<APP_URL>/api/v1/webhooks/vtu`.

## Where real values live

- **`.env.local`:** git-ignored. The app (Next.js) and all `npm run` scripts read it (`scripts/load-env.ts`).
- **`.env.example`:** committed, placeholders only. A test (`tests/repo/env-template.test.ts`) fails if a credential is ever put there.
