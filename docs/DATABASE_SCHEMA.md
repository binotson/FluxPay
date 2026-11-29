# Database Schema

Source of truth: `src/server/db/schema/*.ts` (Drizzle). Migrations: `./drizzle`.

## Conventions

- UUID primary keys (`gen_random_uuid()`).
- `timestamptz` everywhere (stored as UTC instants); `created_at` / `updated_at` on mutable tables.
- Money: `BIGINT` **kobo**, read as JS `bigint`. Columns end in `_kobo`.
- Rates: integer **basis points** (`_bps`, 100 = 1%).
- Every amount column has a `CHECK` (> 0 or ≥ 0); currency columns are checked as ISO-4217 (`^[A-Z]{3}$`).
- Status fields are Postgres enums (see `_shared.ts`).

## Tables (46)

| Domain | Tables |
|---|---|
| Identity | `users`, `user_preferences`, `user_sessions` |
| Financial | `ledger_accounts`, `wallets`, `ledger_transactions`, `ledger_entries` |
| Payments | `payment_transactions`, `payment_webhook_events` |
| Marketplace | `service_categories`, `networks`, `billers`*, `service_providers`, `service_products`, `provider_products`, `user_favourites`* |
| Transactions | `orders`, `order_events`, `provider_transactions`, `refunds` |
| AI | `ai_conversations`, `ai_messages`, `ai_usage`, `ai_action_confirmations` |
| Notifications | `notifications`, `notification_preferences` |
| Business | `referrals`, `reward_accounts`, `reward_transactions`, `promo_codes`, `promo_redemptions`*, `reseller_profiles`, `reseller_pricing`, `reseller_commissions` |
| Support | `support_tickets`, `support_messages` |
| Administration | `admin_roles`, `admin_permissions`, `admin_role_permissions`*, `admin_audit_logs` |
| Infrastructure | `idempotency_keys`, `webhook_events`, `outbox_events`, `system_settings`, `rate_limit_buckets`*, `reconciliation_records`* |

\* Added beyond the original spec list. Why each one was needed:
- `billers`: cable TV companies and DISCOs are not mobile networks.
- `user_favourites`: favourite plans and beneficiaries.
- `promo_redemptions`: enforces per-user promo limits.
- `admin_role_permissions`: join table between roles and permissions.
- `rate_limit_buckets`: rate limiting without Redis.
- `reconciliation_records`: the reconciliation records the spec requires.

## Key relationships and design choices

### Identity
- `users.firebase_uid` is unique. It is the only link to Firebase, and Firestore is not used.
- `users.role` defaults to `CUSTOMER`. No customer-facing endpoint can write it.
- Email is unique case-insensitively (`lower(email)`). Phone numbers must be E.164.

### Ledger
Chart of accounts:

| Account code | Type | Purpose |
|---|---|---|
| `customer_wallet:<userId>` | LIABILITY | What FluxPay owes the customer |
| `system:purchase_escrow` | LIABILITY | Funds held while an order is in flight |
| `system:paystack_clearing` | ASSET | Collected by Paystack, not yet settled |
| `system:provider_float:<code>` | ASSET | Prepaid balance with a VTU supplier |
| `system:sales_revenue` | REVENUE | |
| `system:cost_of_sales` | EXPENSE | |

- `ledger_accounts.balance_kobo` is a **cache**. Only the `ledger_entries_apply` trigger changes it. That trigger also stamps `ledger_entries.balance_after_kobo` and `ledger_entries.account_seq`.
- **Posting order is `account_seq`, not `created_at`.** `account_seq` is 1, 2, 3, … per account, assigned while the account row is locked (migration 0004). `created_at` is the transaction *start* time, so under concurrency it can disagree with the real order in which entries were applied.
- System accounts are seeded by migration 0003. `system:provider_float:<code>` is created on first use and **may go negative**, because our record of a supplier's prepaid balance can lag behind top-ups. Reconciliation compares it with the supplier's own figure.
- **Wallets hold no balance column.** A wallet's balance is its linked ledger account's balance.
- Typical postings:
  - Funding: Dr `paystack_clearing` / Cr `customer_wallet`.
  - Purchase hold: Dr `customer_wallet` / Cr `purchase_escrow`.
  - Settlement: Dr `purchase_escrow` / Cr `sales_revenue`, plus Dr `cost_of_sales` / Cr `provider_float`.
  - Reversal: Dr `purchase_escrow` / Cr `customer_wallet`.

### Orders
An order row covers the whole lifecycle, starting from the quote (`QUOTED`, `AWAITING_CONFIRMATION`).
- Money moves only when the order reaches `PROCESSING`.
- `EXPIRED` and `CANCELLED` were added to the spec's statuses, for quotes that never moved money.

### Provider transactions
- `provider_transactions.request_reference` is generated once per attempt and is unique per provider. Every status query reuses it.

### AI confirmations
- `ai_action_confirmations` stores only the token hash and the payload hash.
- At most one `PENDING` confirmation can exist per order.

## Database-enforced rules (`0001_ledger_integrity.sql`)

| Rule | Mechanism | SQLSTATE |
|---|---|---|
| Ledger transactions and entries, order events, audit logs and reward journal are append-only | `BEFORE UPDATE/DELETE/TRUNCATE` triggers | `FXP01` |
| Each ledger transaction has ≥ 2 entries, one currency, Σ debit = Σ credit | Deferred constraint triggers (checked at COMMIT) | `FXP02` |
| Account balance changes only via entries; account identity is immutable; accounts start at 0 and cannot be deleted | `ledger_accounts_guard` trigger | `FXP03` |
| Entry currency = account currency | `ledger_entries_apply` | `FXP04` |
| Wallet → owner's own non-negative LIABILITY account, immutable link | `wallets_account_guard` | `FXP05` |
| Balance and `last_entry_seq` change only via entries (0004) | `ledger_accounts_guard` | `FXP03` |
| Customer wallets never go negative | `CHECK (allow_negative OR balance_kobo >= 0)` | `23514` → `INSUFFICIENT_FUNDS` |
| A payment funds a wallet at most once | Partial unique index on `(payment_transaction_id) WHERE type='WALLET_FUNDING'` | `23505` |
| An order is held, settled and reversed at most once each | Partial unique `(order_id, type)` | `23505` |
| A transaction is reversed at most once | Partial unique `reverses_transaction_id` | `23505` |
| Webhooks processed once | Unique `(provider, dedupe_key)` / `(source, dedupe_key)` | `23505` |

`src/server/db/errors.ts` maps these errors to domain codes.

## Migration policy

- `npm run db:generate` creates SQL from schema changes. **Review the SQL before committing it.**
- Migrations are applied explicitly with `npm run db:migrate`, never on app start.
- Before migrating production, create a Neon branch as a restore point. Production requires `-- --confirm-production`.
- Destructive changes (drops, type narrowing) need a separate expand → migrate data → contract sequence.

## Seed data

Migration `0002_seed_service_categories` inserts only FluxPay's own four service categories (DATA, AIRTIME, CABLE_TV, ELECTRICITY). It is idempotent.

Networks, billers and products are **not** seeded. They come from the supplier catalogue sync (Phase 7) and are curated by staff through the admin catalogue API.

## Catalogue pricing

- `service_products.pricing_mode` decides the retail price: `COST_PLUS_BPS`, `FIXED_PRICE` or `FACE_VALUE`.
- Prices are computed when the catalogue is read, against the best available supplier offer (`provider_products`). The best offer comes from an active supplier in the deployment's environment, preferred supplier first, then the cheapest.
- A product whose fixed price falls below the current cost is automatically hidden.
- See `src/server/services/catalogue/pricing.ts` and docs/API.md.

## Ledger services (Phase 5)

- **One posting primitive.** `postLedgerTransaction` checks balance in code; the database checks it again at COMMIT.
- **Wallet operations** in `src/server/services/wallet/wallet-service.ts`:
  - `creditWalletFromPayment`
  - `holdFundsForOrder`
  - `settleOrder`
  - `reverseOrderHold`

  Each one:
  - is **idempotent**: a repeat returns the original posting with `alreadyPosted: true`;
  - locks the order or payment row first, so races resolve to exactly one posting;
  - takes the amount and owner from the order or payment row, never from the caller.
- **Lock order.** Every posting locks the customer wallet first, then escrow, then other system accounts. This prevents deadlocks. `inMoneyTransaction` also retries a whole transaction on deadlock or serialization failure.
- **Funding a frozen wallet.** Money received for a frozen wallet is still credited, and held money is still returned to it. Freezing only blocks spending.
- **Settle or reverse, never both.** A settlement records the supplier's actual cost, and flags `loss` if the cost exceeds the price.
- **`npm run ledger:verify`.** It runs a read-only audit in a repeatable-read snapshot and exits 1 on any issue. It recomputes and checks:
  - every balance from entries;
  - the latest running balance;
  - sequence continuity and the running-balance chain;
  - per-transaction and whole-ledger balance;
  - negative balances;
  - escrow against open holds;
  - no order both settled and reversed.
