import type { Pool, RowDataPacket } from 'mysql2/promise';
import { GRN_STATUS } from '../grn/grn.interface.js';
import { searchClause, whereOf } from '../common/search.util.js';
import { PO_STATUS } from './po.interface.js';

export interface PendingItemFilters {
  supplierId?: number;
  /** The delivery location written on the order. */
  location?: string;
  overdueOnly?: boolean;
  search?: string;
}

/** An order is "placed" from approval until everything has arrived. Drafts and unapproved orders are not orders yet. */
const OPEN_PO_STATUSES = [PO_STATUS.Approved, PO_STATUS.SentToSupplier, PO_STATUS.PartiallyReceived];

// Per order line: what has been received through approved GRNs, and what is on a GRN that is not approved yet (it has
// arrived, but is not in stock). A PO can have only one such GRN at a time.
const FROM = `
    FROM purchase_order_lines pol
    JOIN purchase_orders po ON po.id = pol.purchase_order_id
    JOIN suppliers s ON s.id = po.supplier_id
    JOIN items i ON i.id = pol.item_id
    LEFT JOIN item_categories ic ON ic.id = i.category_id
    LEFT JOIN (
      SELECT gl.purchase_order_line_id,
             SUM(CASE WHEN g.status = ${GRN_STATUS.Approved} THEN gl.qty_received ELSE 0 END) AS received,
             SUM(CASE WHEN g.status <> ${GRN_STATUS.Approved} THEN gl.qty_received ELSE 0 END) AS awaiting,
             MAX(CASE WHEN g.status <> ${GRN_STATUS.Approved} THEN g.id END) AS open_grn_id
        FROM grn_lines gl JOIN grns g ON g.id = gl.grn_id
       GROUP BY gl.purchase_order_line_id
    ) rc ON rc.purchase_order_line_id = pol.id
    LEFT JOIN grns og ON og.id = rc.open_grn_id`;

/** Not yet arrived: ordered, less everything that has reached us (approved or waiting for approval). */
const PENDING = '(pol.qty_ordered - COALESCE(rc.received, 0) - COALESCE(rc.awaiting, 0))';
const OVERDUE = '(po.expected_date IS NOT NULL AND po.expected_date < CURDATE())';

/**
 * Items ordered but not yet received, one row per purchase-order line: overdue first, then by expected date. The summary
 * covers everything that matches the filters. Without `paging` every row is returned (for the export).
 */
export async function findPendingItems(
  pool: Pool,
  filters: PendingItemFilters,
  paging?: { page: number; pageSize: number; offset: number },
) {
  const s = searchClause(filters.search, ['po.po_number', 's.name', 's.code', 'i.name', 'i.code']);
  const where = whereOf([
    'po.status IN (?)',
    `ROUND(${PENDING}, 3) > 0`,
    filters.supplierId ? 'po.supplier_id = ?' : '',
    filters.location ? 'po.delivery_location = ?' : '',
    filters.overdueOnly ? OVERDUE : '',
    s.sql,
  ]);
  const params = [
    OPEN_PO_STATUSES,
    ...(filters.supplierId ? [filters.supplierId] : []),
    ...(filters.location ? [filters.location] : []),
    ...s.params,
  ];

  const [totals] = await pool.query<RowDataPacket[]>(
    `SELECT COUNT(*) AS line_count, COUNT(DISTINCT po.id) AS orders, COUNT(DISTINCT po.supplier_id) AS suppliers,
            COALESCE(SUM(${OVERDUE}), 0) AS overdue ${FROM} ${where}`,
    params,
  );
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT pol.id, po.id AS purchase_order_id, po.po_number, po.status AS po_status,
            DATE_FORMAT(po.created_at, '%Y-%m-%d') AS po_date,
            DATE_FORMAT(po.expected_date, '%Y-%m-%d') AS expected_date,
            CASE WHEN ${OVERDUE} THEN DATEDIFF(CURDATE(), po.expected_date) ELSE 0 END AS days_overdue,
            po.delivery_location, s.name AS supplier_name,
            i.code AS item_code, i.name AS item_name, i.unit, ic.name AS category_name,
            pol.qty_ordered, COALESCE(rc.received, 0) AS qty_received, COALESCE(rc.awaiting, 0) AS qty_awaiting,
            ROUND(${PENDING}, 3) AS qty_pending, og.id AS open_grn_id, og.grn_number AS open_grn_number
       ${FROM} ${where}
      ORDER BY ${OVERDUE} DESC, po.expected_date IS NULL, po.expected_date, po.id, pol.id
      ${paging ? 'LIMIT ? OFFSET ?' : ''}`,
    paging ? [...params, paging.pageSize, paging.offset] : params,
  );

  const t = totals[0];
  const summary = {
    lines: Number(t.line_count),
    orders: Number(t.orders),
    suppliers: Number(t.suppliers),
    overdue: Number(t.overdue),
  };
  return {
    // a GRN is only mentioned on the lines it actually covers
    rows: rows.map((r) => (Number(r.qty_awaiting) > 0 ? r : { ...r, open_grn_id: null, open_grn_number: null })),
    total: summary.lines,
    page: paging?.page ?? 1,
    pageSize: paging?.pageSize ?? summary.lines,
    summary,
  };
}
