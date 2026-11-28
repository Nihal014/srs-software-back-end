-- Selling finished goods now takes them out of stock (it did not before: delivery notes, written before finished-goods
-- stock existed, moved nothing).
--   * A delivery note takes its pieces from one stock location (from_location_id).
--   * A direct sale invoice (no delivery note) does the same; an invoice raised from a delivery note moves nothing.
--   * A sales return line is either put back into stock (restock = 1) or is damaged and not restocked.
-- sales_lot_movements records which lots each sale took its pieces from, oldest first. qty is positive when pieces
-- leave and negative when a return puts them back; a return row carries the same source line as the sale it reverses,
-- so what can still go back to each lot is SUM(qty). Each row also changes product_lots.qty_consumed, so the one stock
-- formula (qty_received - qty_consumed + qty_adjusted) stays true.
-- Sales made before this are brought in by scripts/backfill-sales-stock.cjs.
ALTER TABLE delivery_notes
  ADD COLUMN from_location_id INT NULL AFTER sales_order_id,
  ADD CONSTRAINT fk_dn_from_location FOREIGN KEY (from_location_id) REFERENCES delivery_locations(id);

ALTER TABLE sales_invoices
  ADD COLUMN from_location_id INT NULL AFTER sales_location_id,
  ADD CONSTRAINT fk_si_from_location FOREIGN KEY (from_location_id) REFERENCES delivery_locations(id);

ALTER TABLE sales_return_lines
  ADD COLUMN restock TINYINT(1) NOT NULL DEFAULT 0 AFTER reason;

CREATE TABLE sales_lot_movements (
  id INT AUTO_INCREMENT PRIMARY KEY,
  lot_id INT NOT NULL,
  qty DECIMAL(12,3) NOT NULL,
  delivery_note_line_id INT NULL,
  sales_invoice_line_id INT NULL,
  sales_return_line_id INT NULL,
  created_by INT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_slm_lot FOREIGN KEY (lot_id) REFERENCES product_lots(id),
  CONSTRAINT fk_slm_dn_line FOREIGN KEY (delivery_note_line_id) REFERENCES delivery_note_lines(id),
  CONSTRAINT fk_slm_invoice_line FOREIGN KEY (sales_invoice_line_id) REFERENCES sales_invoice_lines(id),
  CONSTRAINT fk_slm_return_line FOREIGN KEY (sales_return_line_id) REFERENCES sales_return_lines(id),
  CONSTRAINT fk_slm_user FOREIGN KEY (created_by) REFERENCES users(id),
  KEY idx_slm_lot (lot_id)
) ENGINE=InnoDB;
