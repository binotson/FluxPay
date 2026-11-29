-- FluxPay's own service categories. These are product definitions, not
-- supplier data: networks, billers and products come from the supplier
-- catalogue sync (Phase 7) and are never seeded by hand.
-- Idempotent: re-running leaves existing rows (and any admin edits) untouched.
INSERT INTO "service_categories" ("code", "name", "description", "sort_order")
VALUES
  ('DATA', 'Data', 'Mobile data bundles', 10),
  ('AIRTIME', 'Airtime', 'Mobile airtime top-up', 20),
  ('CABLE_TV', 'Cable TV', 'TV subscription renewal', 30),
  ('ELECTRICITY', 'Electricity', 'Prepaid tokens and postpaid bills', 40)
ON CONFLICT ("code") DO NOTHING;
