// Numeric code convention, mirrored by hand in the frontend (grn.model.ts).
export const GRN_STATUS = {
  Draft: 1,
  PendingApproval: 2,
  Approved: 3,
} as const;
export type GrnStatus = (typeof GRN_STATUS)[keyof typeof GRN_STATUS];

export const GRN_STATUS_LABEL: Record<GrnStatus, string> = {
  [GRN_STATUS.Draft]: 'Draft',
  [GRN_STATUS.PendingApproval]: 'Pending Approval',
  [GRN_STATUS.Approved]: 'Approved',
};

/**
 * Received quantity per PO line, counting APPROVED receipts only. Every "how much has arrived" figure must use this:
 * a draft or a receipt waiting for approval has not arrived as far as the order and the stock are concerned.
 */
export const APPROVED_RECEIVED_BY_PO_LINE = `
  SELECT gl.purchase_order_line_id, SUM(gl.qty_received) AS qty_received
    FROM grn_lines gl
    JOIN grns ag ON ag.id = gl.grn_id AND ag.status = ${GRN_STATUS.Approved}
   GROUP BY gl.purchase_order_line_id`;
