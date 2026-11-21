-- Target price on a purchase order line: the item's stored price (items.rate) at the moment the line is saved, kept for
-- comparison with the unit rate. It is filled in by the system, never typed, and it is internal: it is never printed and
-- never shown to the supplier. Keeping it on the line means a later change to the item's price does not rewrite old orders.
ALTER TABLE purchase_order_lines ADD COLUMN target_rate DECIMAL(14,6) NULL AFTER rate;
