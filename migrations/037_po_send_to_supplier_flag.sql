-- Whether a purchase order is formally sent to the supplier is now a choice made on the order itself.
-- Early on, orders are placed by phone or message and never "sent" through the system, so the flag is off by
-- default and goods can be received as soon as the order is approved. When it is ticked the order has to be
-- sent to the supplier first (Approved -> Sent to Supplier), exactly as before.
ALTER TABLE purchase_orders ADD COLUMN send_to_supplier TINYINT(1) NOT NULL DEFAULT 0 AFTER status;

-- Orders that have already been sent (or received, or closed) were sent through the system.
-- status: 4 = Sent to Supplier, 5 = Partially Received, 6 = Fully Received, 7 = Closed.
UPDATE purchase_orders SET send_to_supplier = 1 WHERE status IN (4, 5, 6, 7);
