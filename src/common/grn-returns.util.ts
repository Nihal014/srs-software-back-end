import type { Pool, RowDataPacket } from 'mysql2/promise';

/** How much of one GRN line one purchase return sent back to the supplier. */
export interface GrnLineReturn {
  grn_id: number;
  grn_line_id: number;
  id: number;
  return_number: string;
  return_date: string;
  qty: number;
}

export interface ReturnRef {
  id: number;
  return_number: string;
  return_date: string;
  qty: number;
}

/**
 * The purchase returns made against the given GRNs, per GRN line. A return line points at a batch, and every batch
 * (including one moved to another location) keeps the GRN line it came in on. The GRN's own quantities are never
 * changed by a return: "returned" and "net accepted" are worked out from these rows.
 */
export async function grnLineReturns(pool: Pool, grnIds: number[]): Promise<GrnLineReturn[]> {
  if (!grnIds.length) return [];
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT gl.grn_id, gl.id AS grn_line_id, pr.id, pr.return_number,
            DATE_FORMAT(pr.return_date, '%Y-%m-%d') AS return_date, SUM(prl.qty) AS qty
       FROM purchase_return_lines prl
       JOIN purchase_returns pr ON pr.id = prl.purchase_return_id
       JOIN batches b ON b.id = prl.batch_id
       JOIN grn_lines gl ON gl.id = b.grn_line_id
      WHERE gl.grn_id IN (?)
      GROUP BY gl.id, pr.id
      ORDER BY pr.return_date, pr.id`,
    [grnIds],
  );
  return rows as unknown as GrnLineReturn[];
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** The total returned from a set of those rows, and the returns it came from (one entry per return). */
export function summariseReturns(rows: GrnLineReturn[]): { qty_returned: number; returns: ReturnRef[] } {
  const byReturn = new Map<number, ReturnRef>();
  for (const r of rows) {
    const ref = byReturn.get(r.id) ?? { id: r.id, return_number: r.return_number, return_date: r.return_date, qty: 0 };
    ref.qty = round3(ref.qty + Number(r.qty));
    byReturn.set(r.id, ref);
  }
  const returns = [...byReturn.values()];
  return { qty_returned: round3(returns.reduce((a, r) => a + r.qty, 0)), returns };
}
