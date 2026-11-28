-- GRN draft and approval, like the purchase order: Draft -> Pending Approval -> Approved. Nothing reaches stock until a
-- GRN is approved (batches, item cost, PO received status, billing and returns all wait for it).
-- status: 1 = Draft, 2 = Pending approval, 3 = Approved - see GRN_STATUS in grn.interface.ts.
-- Every GRN that already exists was posted straight to stock, so it is Approved: it is added with 3 as the default and
-- the default is then changed to Draft for new ones.
ALTER TABLE grns
  ADD COLUMN status TINYINT NOT NULL DEFAULT 3 AFTER purchase_order_id,
  ADD COLUMN sent_back_reason VARCHAR(255) NULL,
  ADD COLUMN created_by INT NULL,
  ADD COLUMN approved_by INT NULL,
  ADD COLUMN approved_at DATETIME NULL,
  ADD CONSTRAINT fk_grn_created_by FOREIGN KEY (created_by) REFERENCES users(id),
  ADD CONSTRAINT fk_grn_approved_by FOREIGN KEY (approved_by) REFERENCES users(id),
  ADD KEY idx_grn_status (status);

ALTER TABLE grns ALTER COLUMN status SET DEFAULT 1;
