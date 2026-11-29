-- FluxPay's system chart of accounts (NGN). Created with a zero balance; balances
-- change only through ledger postings. Idempotent.
--
--   system:paystack_clearing  ASSET      money collected by Paystack, not yet settled to our bank
--   system:purchase_escrow    LIABILITY  customer money held while an order is being fulfilled
--   system:sales_revenue      REVENUE    retail value of completed orders
--   system:cost_of_sales      EXPENSE    supplier cost of completed orders
--
-- Supplier float accounts ("system:provider_float:<CODE>", ASSET) are created per
-- supplier by the application. They may go negative: our record of a supplier's
-- prepaid balance can lag behind top-ups, and reconciliation compares it with
-- the supplier's own figure.
INSERT INTO "ledger_accounts" ("code", "name", "type", "currency", "is_system", "allow_negative")
VALUES
  ('system:paystack_clearing', 'Paystack clearing', 'ASSET', 'NGN', true, false),
  ('system:purchase_escrow', 'Purchase escrow', 'LIABILITY', 'NGN', true, false),
  ('system:sales_revenue', 'Sales revenue', 'REVENUE', 'NGN', true, false),
  ('system:cost_of_sales', 'Cost of sales', 'EXPENSE', 'NGN', true, false)
ON CONFLICT ("code") DO NOTHING;
