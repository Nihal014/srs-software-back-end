import { BadRequestException } from '@nestjs/common';
import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import { round3 } from './sales-docs.interface.js';

/** The sale line the pieces belong to: a delivery note line, or a line of a direct sale invoice. */
export type SaleSource = { deliveryNoteLineId: number } | { invoiceLineId: number };

const sourceColumns = (source: SaleSource) =>
  'deliveryNoteLineId' in source
    ? { column: 'delivery_note_line_id', id: source.deliveryNoteLineId }
    : { column: 'sales_invoice_line_id', id: source.invoiceLineId };

/** The stock location a sale takes its pieces from. */
export async function stockLocation(conn: PoolConnection, locationId: number | null | undefined) {
  if (!locationId) throw new BadRequestException('Choose the stock location the goods leave from.');
  const [rows] = await conn.query<RowDataPacket[]>('SELECT id, name FROM delivery_locations WHERE id = ?', [locationId]);
  if (!rows[0]) throw new BadRequestException('Unknown stock location.');
  return rows[0] as unknown as { id: number; name: string };
}

/**
 * Takes sold pieces out of finished-goods stock at one location, oldest production first, and records which lots they
 * came from. A sale can never take more than is there. Call inside the sale's transaction: the lots are locked, so two
 * sales at the same moment cannot take the same pieces.
 */
export async function takeSoldPieces(
  conn: PoolConnection,
  sale: { location: { id: number; name: string }; productId: number; qty: number; source: SaleSource; userId: number | null },
) {
  const [lots] = await conn.query<RowDataPacket[]>(
    `SELECT l.id, (l.qty_received - l.qty_consumed + l.qty_adjusted) AS available
       FROM product_lots l
       JOIN bundle_productions p ON p.id = l.production_id
      WHERE l.location_id = ? AND l.bundle_product_id = ? AND (l.qty_received - l.qty_consumed + l.qty_adjusted) > 0
      ORDER BY p.produced_date, l.id
        FOR UPDATE`,
    [sale.location.id, sale.productId],
  );
  const inStock = round3(lots.reduce((a, l) => a + Number(l.available), 0));
  if (round3(sale.qty) > inStock) {
    const [product] = await conn.query<RowDataPacket[]>('SELECT name FROM bundle_products WHERE id = ?', [sale.productId]);
    throw new BadRequestException(
      `"${product[0]?.name}": only ${inStock} in stock at ${sale.location.name}, so ${round3(sale.qty)} can't leave from there. ` +
        'Record the production, or transfer the pieces to this location first.',
    );
  }

  const { column, id } = sourceColumns(sale.source);
  let remaining = round3(sale.qty);
  for (const lot of lots) {
    if (remaining <= 0) break;
    const take = round3(Math.min(Number(lot.available), remaining));
    await conn.query('UPDATE product_lots SET qty_consumed = qty_consumed + ? WHERE id = ?', [take, lot.id]);
    await conn.query(`INSERT INTO sales_lot_movements (lot_id, qty, ${column}, created_by) VALUES (?, ?, ?, ?)`, [
      lot.id, take, id, sale.userId,
    ]);
    remaining = round3(remaining - take);
  }
}

/**
 * Puts returned pieces back into the lots the sale took them from (so their production date and cost stay right),
 * starting with the lot taken last. `sources` are the sale lines the returned product left on.
 */
export async function restockReturnedPieces(
  conn: PoolConnection,
  back: { sources: SaleSource[]; qty: number; returnLineId: number; productName: string; userId: number },
) {
  let remaining = round3(back.qty);
  for (const source of back.sources) {
    if (remaining <= 0) break;
    const { column, id } = sourceColumns(source);
    // What is still out of each lot for this sale line: taken, less anything an earlier return already put back.
    const [lots] = await conn.query<RowDataPacket[]>(
      `SELECT m.lot_id, SUM(m.qty) AS still_out, MAX(m.id) AS last_id
         FROM sales_lot_movements m WHERE m.${column} = ?
        GROUP BY m.lot_id HAVING still_out > 0
        ORDER BY last_id DESC`,
      [id],
    );
    for (const lot of lots) {
      if (remaining <= 0) break;
      const put = round3(Math.min(Number(lot.still_out), remaining));
      await conn.query('SELECT id FROM product_lots WHERE id = ? FOR UPDATE', [lot.lot_id]);
      await conn.query('UPDATE product_lots SET qty_consumed = qty_consumed - ? WHERE id = ?', [put, lot.lot_id]);
      await conn.query(
        `INSERT INTO sales_lot_movements (lot_id, qty, ${column}, sales_return_line_id, created_by) VALUES (?, ?, ?, ?, ?)`,
        [lot.lot_id, -put, id, back.returnLineId, back.userId],
      );
      remaining = round3(remaining - put);
    }
  }
  if (remaining > 0) {
    throw new BadRequestException(
      `"${back.productName}": there is no record of ${remaining} of these leaving stock, so they can't be put back. ` +
        'Mark the line "Damaged, don\'t restock".',
    );
  }
}

/** Undoes a direct sale being deleted: the pieces go back, and the record of them leaving is removed. */
export async function releaseInvoiceStock(conn: PoolConnection, invoiceId: number) {
  const [moved] = await conn.query<RowDataPacket[]>(
    `SELECT m.lot_id, SUM(m.qty) AS qty
       FROM sales_lot_movements m JOIN sales_invoice_lines l ON l.id = m.sales_invoice_line_id
      WHERE l.sales_invoice_id = ? GROUP BY m.lot_id`,
    [invoiceId],
  );
  for (const m of moved) {
    await conn.query('UPDATE product_lots SET qty_consumed = qty_consumed - ? WHERE id = ?', [m.qty, m.lot_id]);
  }
  await conn.query(
    `DELETE m FROM sales_lot_movements m JOIN sales_invoice_lines l ON l.id = m.sales_invoice_line_id
      WHERE l.sales_invoice_id = ?`,
    [invoiceId],
  );
}
