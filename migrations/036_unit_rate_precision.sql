-- A purchase order can be placed at a net price ("10 kg of chicken for Rs 2000") and the unit rate worked out
-- from it. 2000 / 3 kg is 666.666666..., so the rate needs more than 2 decimals for the line to come back to
-- exactly the typed total. Rates keep 6 decimals from the purchase order through to the costing that copies them.
ALTER TABLE purchase_order_lines MODIFY rate DECIMAL(14,6) NOT NULL;
ALTER TABLE purchase_return_lines MODIFY rate DECIMAL(14,6) NOT NULL;
ALTER TABLE bundle_consumptions MODIFY rate_at_time DECIMAL(14,6) NOT NULL;
ALTER TABLE bundle_production_ingredients MODIFY rate DECIMAL(14,6) NOT NULL;
