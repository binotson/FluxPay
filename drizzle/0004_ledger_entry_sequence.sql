-- Per-account posting sequence for ledger entries.
--
-- created_at is the *transaction start* time, so under concurrency it does not
-- reflect the order in which entries were applied to an account (a transaction
-- can start first but obtain the account lock last). account_seq is assigned
-- by the posting trigger while the account row is locked, so ordering by
-- account_seq always matches balance_after_kobo.

ALTER TABLE "ledger_accounts" ADD COLUMN "last_entry_seq" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "ledger_entries" ADD COLUMN "account_seq" bigint DEFAULT 0 NOT NULL;--> statement-breakpoint

-- Backfill existing history (before go-live this is test data only), in the
-- best available order. The append-only and balance guards are suspended only
-- inside this migration's transaction.
ALTER TABLE "ledger_entries" DISABLE TRIGGER ledger_entries_append_only;--> statement-breakpoint
ALTER TABLE "ledger_accounts" DISABLE TRIGGER ledger_accounts_guard;--> statement-breakpoint
UPDATE "ledger_entries" e
   SET "account_seq" = s.seq
  FROM (SELECT id, row_number() OVER (PARTITION BY account_id ORDER BY created_at, id) AS seq FROM "ledger_entries") s
 WHERE e.id = s.id;--> statement-breakpoint
UPDATE "ledger_accounts" a
   SET "last_entry_seq" = coalesce((SELECT max(account_seq) FROM "ledger_entries" e WHERE e.account_id = a.id), 0);--> statement-breakpoint
ALTER TABLE "ledger_entries" ENABLE TRIGGER ledger_entries_append_only;--> statement-breakpoint
ALTER TABLE "ledger_accounts" ENABLE TRIGGER ledger_accounts_guard;--> statement-breakpoint

CREATE UNIQUE INDEX "ledger_entries_account_seq_uq" ON "ledger_entries" USING btree ("account_id","account_seq");--> statement-breakpoint

-- Posting trigger: also stamps account_seq under the account lock.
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
     SET balance_kobo = balance_kobo + delta,
         last_entry_seq = last_entry_seq + 1,
         updated_at = now()
   WHERE id = NEW.account_id
  RETURNING balance_kobo, last_entry_seq INTO NEW.balance_after_kobo, NEW.account_seq;
  PERFORM set_config('fluxpay.ledger_posting', 'off', true);

  RETURN NEW;
END;
$$;--> statement-breakpoint

-- Account guard: the sequence, like the balance, only changes through postings.
CREATE OR REPLACE FUNCTION fluxpay_ledger_account_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.balance_kobo <> 0 OR NEW.last_entry_seq <> 0 THEN
      RAISE EXCEPTION 'ledger accounts must be created with a zero balance' USING ERRCODE = 'FXP03';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'ledger accounts cannot be deleted' USING ERRCODE = 'FXP03';
  END IF;

  IF (NEW.balance_kobo IS DISTINCT FROM OLD.balance_kobo OR NEW.last_entry_seq IS DISTINCT FROM OLD.last_entry_seq)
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
