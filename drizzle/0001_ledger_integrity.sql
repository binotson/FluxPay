-- FluxPay financial integrity rules, enforced in the database so that no
-- application bug, admin tool or ad-hoc script can bypass them.
--
-- Custom SQLSTATE codes (mapped to domain errors in src/server/db/errors.ts):
--   FXP01  append-only table modified
--   FXP02  unbalanced ledger transaction
--   FXP03  ledger account balance/identity changed outside a ledger posting
--   FXP04  entry currency does not match account currency
--   FXP05  wallet linked to an invalid ledger account
--   (insufficient funds surfaces as check violation ledger_accounts_non_negative_ck)

-- ─── 1. Append-only tables ──────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION fluxpay_forbid_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'table "%" is append-only; % is not allowed', TG_TABLE_NAME, TG_OP
    USING ERRCODE = 'FXP01';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER ledger_transactions_append_only BEFORE UPDATE OR DELETE ON ledger_transactions
  FOR EACH ROW EXECUTE FUNCTION fluxpay_forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER ledger_transactions_no_truncate BEFORE TRUNCATE ON ledger_transactions
  FOR EACH STATEMENT EXECUTE FUNCTION fluxpay_forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER ledger_entries_append_only BEFORE UPDATE OR DELETE ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION fluxpay_forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER ledger_entries_no_truncate BEFORE TRUNCATE ON ledger_entries
  FOR EACH STATEMENT EXECUTE FUNCTION fluxpay_forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER order_events_append_only BEFORE UPDATE OR DELETE ON order_events
  FOR EACH ROW EXECUTE FUNCTION fluxpay_forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER admin_audit_logs_append_only BEFORE UPDATE OR DELETE ON admin_audit_logs
  FOR EACH ROW EXECUTE FUNCTION fluxpay_forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER admin_audit_logs_no_truncate BEFORE TRUNCATE ON admin_audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION fluxpay_forbid_mutation();
--> statement-breakpoint
CREATE TRIGGER reward_transactions_append_only BEFORE UPDATE OR DELETE ON reward_transactions
  FOR EACH ROW EXECUTE FUNCTION fluxpay_forbid_mutation();
--> statement-breakpoint

-- ─── 2. Posting a ledger entry updates the account balance cache ────────────
-- Runs BEFORE INSERT so it can lock the account row (serialising concurrent
-- postings to the same account) and stamp balance_after_kobo.
CREATE OR REPLACE FUNCTION fluxpay_ledger_entry_apply() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  acc_type ledger_account_type;
  acc_currency text;
  delta bigint;
BEGIN
  SELECT type, currency INTO acc_type, acc_currency
    FROM ledger_accounts WHERE id = NEW.account_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ledger account % not found', NEW.account_id USING ERRCODE = 'foreign_key_violation';
  END IF;

  IF acc_currency <> NEW.currency THEN
    RAISE EXCEPTION 'entry currency % does not match account currency %', NEW.currency, acc_currency
      USING ERRCODE = 'FXP04';
  END IF;

  IF acc_type IN ('ASSET', 'EXPENSE') THEN
    delta := CASE WHEN NEW.direction = 'DEBIT' THEN NEW.amount_kobo ELSE -NEW.amount_kobo END;
  ELSE
    delta := CASE WHEN NEW.direction = 'CREDIT' THEN NEW.amount_kobo ELSE -NEW.amount_kobo END;
  END IF;

  PERFORM set_config('fluxpay.ledger_posting', 'on', true);
  UPDATE ledger_accounts
     SET balance_kobo = balance_kobo + delta, updated_at = now()
   WHERE id = NEW.account_id
  RETURNING balance_kobo INTO NEW.balance_after_kobo;
  PERFORM set_config('fluxpay.ledger_posting', 'off', true);

  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER ledger_entries_apply BEFORE INSERT ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION fluxpay_ledger_entry_apply();
--> statement-breakpoint

-- ─── 3. Ledger accounts can only change balance through postings ────────────
CREATE OR REPLACE FUNCTION fluxpay_ledger_account_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.balance_kobo <> 0 THEN
      RAISE EXCEPTION 'ledger accounts must be created with a zero balance' USING ERRCODE = 'FXP03';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ledger accounts cannot be deleted' USING ERRCODE = 'FXP03';
  END IF;

  IF NEW.balance_kobo IS DISTINCT FROM OLD.balance_kobo
     AND coalesce(current_setting('fluxpay.ledger_posting', true), 'off') <> 'on' THEN
    RAISE EXCEPTION 'ledger account balance can only change through ledger entries' USING ERRCODE = 'FXP03';
  END IF;

  IF NEW.type IS DISTINCT FROM OLD.type
     OR NEW.currency IS DISTINCT FROM OLD.currency
     OR NEW.user_id IS DISTINCT FROM OLD.user_id
     OR NEW.code IS DISTINCT FROM OLD.code
     OR NEW.is_system IS DISTINCT FROM OLD.is_system THEN
    RAISE EXCEPTION 'ledger account identity fields are immutable' USING ERRCODE = 'FXP03';
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER ledger_accounts_guard BEFORE INSERT OR UPDATE OR DELETE ON ledger_accounts
  FOR EACH ROW EXECUTE FUNCTION fluxpay_ledger_account_guard();
--> statement-breakpoint

-- ─── 4. Every ledger transaction must balance (checked at COMMIT) ───────────
CREATE OR REPLACE FUNCTION fluxpay_ledger_check_balanced() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  txn_id uuid;
  n integer;
  n_currencies integer;
  debits bigint;
  credits bigint;
BEGIN
  -- Separate branches: PL/pgSQL resolves NEW.<field> per statement, and
  -- ledger_transactions rows have no transaction_id field.
  IF TG_TABLE_NAME = 'ledger_entries' THEN
    txn_id := NEW.transaction_id;
  ELSE
    txn_id := NEW.id;
  END IF;

  SELECT count(*),
         count(DISTINCT currency),
         coalesce(sum(amount_kobo) FILTER (WHERE direction = 'DEBIT'), 0),
         coalesce(sum(amount_kobo) FILTER (WHERE direction = 'CREDIT'), 0)
    INTO n, n_currencies, debits, credits
    FROM ledger_entries
   WHERE transaction_id = txn_id;

  IF n < 2 THEN
    RAISE EXCEPTION 'ledger transaction % has % entries; at least 2 required', txn_id, n
      USING ERRCODE = 'FXP02';
  END IF;
  IF n_currencies <> 1 THEN
    RAISE EXCEPTION 'ledger transaction % mixes currencies', txn_id USING ERRCODE = 'FXP02';
  END IF;
  IF debits <> credits THEN
    RAISE EXCEPTION 'ledger transaction % is unbalanced: debits % <> credits %', txn_id, debits, credits
      USING ERRCODE = 'FXP02';
  END IF;

  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER ledger_entries_balanced AFTER INSERT ON ledger_entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION fluxpay_ledger_check_balanced();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER ledger_transactions_balanced AFTER INSERT ON ledger_transactions
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION fluxpay_ledger_check_balanced();
--> statement-breakpoint

-- ─── 5. Wallets must point at the owner's own customer liability account ────
CREATE OR REPLACE FUNCTION fluxpay_wallet_account_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  acc RECORD;
BEGIN
  IF TG_OP = 'UPDATE' AND (NEW.ledger_account_id IS DISTINCT FROM OLD.ledger_account_id
                           OR NEW.user_id IS DISTINCT FROM OLD.user_id
                           OR NEW.currency IS DISTINCT FROM OLD.currency) THEN
    RAISE EXCEPTION 'wallet owner, currency and ledger account are immutable' USING ERRCODE = 'FXP05';
  END IF;

  SELECT type, user_id, currency, is_system, allow_negative INTO acc
    FROM ledger_accounts WHERE id = NEW.ledger_account_id;

  IF acc.type IS DISTINCT FROM 'LIABILITY'::ledger_account_type
     OR acc.is_system
     OR acc.allow_negative
     OR acc.user_id IS DISTINCT FROM NEW.user_id
     OR acc.currency IS DISTINCT FROM NEW.currency THEN
    RAISE EXCEPTION 'wallet must be linked to its owner''s non-negative LIABILITY account in the same currency'
      USING ERRCODE = 'FXP05';
  END IF;

  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER wallets_account_guard BEFORE INSERT OR UPDATE ON wallets
  FOR EACH ROW EXECUTE FUNCTION fluxpay_wallet_account_guard();
