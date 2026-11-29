-- Gateway fees (Paystack) are an expense of FluxPay: the customer's wallet is
-- credited with the full amount they paid, and Paystack settles the amount
-- less its fee. Funding posts: Cr customer_wallet (amount),
-- Dr paystack_clearing (amount - fee), Dr payment_fees (fee). Idempotent.
INSERT INTO "ledger_accounts" ("code", "name", "type", "currency", "is_system", "allow_negative")
VALUES ('system:payment_fees', 'Payment gateway fees', 'EXPENSE', 'NGN', true, false)
ON CONFLICT ("code") DO NOTHING;
