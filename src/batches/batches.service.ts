import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Pool, RowDataPacket } from 'mysql2/promise';
import { DB_POOL } from '../config/database.module.js';
import type { Paged } from '../common/pagination.util.js';
import type { AdjustBatchDto } from './dto/adjust-batch.dto.js';
import { searchClause, whereOf } from '../common/search.util.js';
import { WRITE_OFF_REASONS } from './batch.interface.js';

export interface WriteOffFilters {
  from?: string;
  to?: string;
  reason?: number;
  locationId?: number;
  search?: string;
}

// What the stock cost when it was bought: the unit rate on the purchase order it came in on. Unlike the item's average
// rate it never changes later, so the report gives the same figures whenever it is run.
const WRITE_OFF_VALUE = 'ROUND(-ba.qty * pol.rate, 2)';
const WRITE_OFF_FROM = `
    FROM batch_adjustments ba
    JOIN batches b ON b.id = ba.batch_id
    JOIN items i ON i.id = b.item_id
    LEFT JOIN item_categories ic ON ic.id = i.category_id
    JOIN delivery_locations loc ON loc.id = b.location_id
    JOIN grn_lines gl ON gl.id = b.grn_line_id
    JOIN grns g ON g.id = gl.grn_id
    JOIN purchase_order_lines pol ON pol.id = gl.purchase_order_line_id
    LEFT JOIN users u ON u.id = ba.created_by`;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const BATCH_SELECT_COLUMNS = `
  SELECT b.*, i.name AS item_name, i.unit, i.rate AS item_rate, ic.name AS category_name, loc.name AS location_name,
         gl.grn_id, g.grn_number, g.purchase_order_id, po.po_number,
         (b.qty_received - b.qty_consumed + b.qty_adjusted) AS qty_available,
         DATEDIFF(b.expiry_date, CURDATE()) AS days_to_expiry`;

const BATCH_FROM = `
    FROM batches b
    JOIN items i ON i.id = b.item_id
    LEFT JOIN item_categories ic ON ic.id = i.category_id
    JOIN delivery_locations loc ON loc.id = b.location_id
    JOIN grn_lines gl ON gl.id = b.grn_line_id
    JOIN grns g ON g.id = gl.grn_id
    JOIN purchase_orders po ON po.id = g.purchase_order_id
`;

const BATCH_SELECT = `${BATCH_SELECT_COLUMNS}${BATCH_FROM}`;

@Injectable()
export class BatchesService {
  constructor(@Inject(DB_POOL) private readonly pool: Pool) {}

  /** With `paging` omitted, returns the plain array as before — Stock Summary needs every batch
   * to aggregate usable/expired quantity per item, so it always calls this unpaginated. With
   * `paging` set, returns `{rows, total, page, pageSize}` for the paginated Batches & Expiry tab. */
  async findAll(): Promise<any[]>;
  async findAll(paging: { page: number; pageSize: number; offset: number }, locationId?: number, search?: string): Promise<Paged<any>>;
  async findAll(paging?: { page: number; pageSize: number; offset: number }, locationId?: number, search?: string) {
    const s = searchClause(search, ['b.batch_number', 'i.name', 'i.code', 'loc.name', 'g.grn_number', 'po.po_number']);
    const where = whereOf([locationId ? 'b.location_id = ?' : '', s.sql]);
    const whereParams = [...(locationId ? [locationId] : []), ...s.params];
    let total: number | null = null;
    if (paging) {
      const [countRows] = await this.pool.query<RowDataPacket[]>(`SELECT COUNT(*) AS total ${BATCH_FROM} ${where}`, whereParams);
      total = Number(countRows[0].total);
    }
    const limitClause = paging ? 'LIMIT ? OFFSET ?' : '';
    const [rows] = await this.pool.query<RowDataPacket[]>(
      `${BATCH_SELECT} ${where} ORDER BY b.expiry_date ASC ${limitClause}`,
      paging ? [...whereParams, paging.pageSize, paging.offset] : whereParams,
    );
    return paging ? { rows, total: total!, page: paging.page, pageSize: paging.pageSize } : rows;
  }

  /**
   * The write-off report: stock removed by hand, newest first, with totals per reason for everything that matches the
   * filters (not just the page shown). Without `paging` every matching row is returned, for the export. Rates and
   * values are for Admins only, like the other stock values.
   */
  async writeOffs(filters: WriteOffFilters, withValues: boolean, paging?: { page: number; pageSize: number; offset: number }) {
    const reasons = filters.reason && WRITE_OFF_REASONS.includes(filters.reason) ? [filters.reason] : WRITE_OFF_REASONS;
    const from = filters.from && DATE.test(filters.from) ? filters.from : undefined;
    const to = filters.to && DATE.test(filters.to) ? filters.to : undefined;
    const s = searchClause(filters.search, ['b.batch_number', 'i.name', 'i.code', 'loc.name', 'g.grn_number', 'ba.remarks', 'u.name']);
    const where = whereOf([
      'ba.qty < 0',
      'ba.reason IN (?)',
      from ? 'ba.created_at >= ?' : '',
      to ? 'ba.created_at < DATE_ADD(?, INTERVAL 1 DAY)' : '',
      filters.locationId ? 'b.location_id = ?' : '',
      s.sql,
    ]);
    const params = [reasons, ...(from ? [from] : []), ...(to ? [to] : []), ...(filters.locationId ? [filters.locationId] : []), ...s.params];

    const [totals] = await this.pool.query<RowDataPacket[]>(
      `SELECT ba.reason, COUNT(*) AS entries, SUM(${WRITE_OFF_VALUE}) AS value ${WRITE_OFF_FROM} ${where}
        GROUP BY ba.reason ORDER BY ba.reason`,
      params,
    );
    const [rows] = await this.pool.query<RowDataPacket[]>(
      `SELECT ba.id, DATE_FORMAT(ba.created_at, '%Y-%m-%d') AS date, -ba.qty AS qty, ba.reason, ba.remarks,
              u.name AS written_off_by, i.code AS item_code, i.name AS item_name, i.unit, ic.name AS category_name,
              b.batch_number, DATE_FORMAT(b.expiry_date, '%Y-%m-%d') AS expiry_date, loc.name AS location_name,
              g.id AS grn_id, g.grn_number, pol.rate, ${WRITE_OFF_VALUE} AS value
         ${WRITE_OFF_FROM} ${where}
        ORDER BY ba.created_at DESC, ba.id DESC
        ${paging ? 'LIMIT ? OFFSET ?' : ''}`,
      paging ? [...params, paging.pageSize, paging.offset] : params,
    );

    const byReason = totals.map((t) => ({
      reason: Number(t.reason),
      entries: Number(t.entries),
      value: withValues ? Number(t.value) : null,
    }));
    const entries = byReason.reduce((a, t) => a + t.entries, 0);
    return {
      rows: withValues ? rows : rows.map((r) => ({ ...r, rate: null, value: null })),
      total: entries,
      page: paging?.page ?? 1,
      pageSize: paging?.pageSize ?? entries,
      summary: {
        entries,
        value: withValues ? Math.round(totals.reduce((a, t) => a + Number(t.value), 0) * 100) / 100 : null,
        byReason,
      },
    };
  }

  async adjustmentsFor(batchId: number) {
    const [rows] = await this.pool.query<RowDataPacket[]>(
      `SELECT ba.*, u.name AS created_by_name
         FROM batch_adjustments ba
         LEFT JOIN users u ON u.id = ba.created_by
        WHERE ba.batch_id = ?
        ORDER BY ba.created_at DESC`,
      [batchId],
    );
    return rows;
  }

  /**
   * Manual stock correction (expiry write-off, damage, a stock-count fix, or anything else) —
   * never a delete or an in-place overwrite, so the batch's own numbers always explain
   * themselves from `qty_received`, `qty_consumed` and the sum of its adjustments. `dto.qty` is
   * signed: negative removes stock, positive adds it back (e.g. an earlier write-off undone).
   */
  async adjust(batchId: number, dto: AdjustBatchDto, userId: number) {
    const conn = await this.pool.getConnection();
    try {
      await conn.beginTransaction();

      const [rows] = await conn.query<RowDataPacket[]>(
        `SELECT b.*, i.name AS item_name,
                (b.qty_received - b.qty_consumed + b.qty_adjusted) AS qty_available
           FROM batches b JOIN items i ON i.id = b.item_id WHERE b.id = ? FOR UPDATE`,
        [batchId],
      );
      const batch = rows[0];
      if (!batch) throw new NotFoundException(`Batch ${batchId} not found`);

      const newAvailable = Math.round((Number(batch.qty_available) + dto.qty) * 1000) / 1000;
      if (newAvailable < 0) {
        throw new BadRequestException(
          `"${batch.item_name}" (${batch.batch_number}) only has ${batch.qty_available} available — can't remove ${Math.abs(dto.qty)}.`,
        );
      }

      await conn.query('UPDATE batches SET qty_adjusted = qty_adjusted + ? WHERE id = ?', [dto.qty, batchId]);
      await conn.query(
        `INSERT INTO batch_adjustments (batch_id, qty, reason, remarks, created_by) VALUES (?, ?, ?, ?, ?)`,
        [batchId, dto.qty, dto.reason, dto.remarks?.trim() || null, userId],
      );

      await conn.commit();
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }

    const [updated] = await this.pool.query<RowDataPacket[]>(`${BATCH_SELECT} WHERE b.id = ?`, [batchId]);
    return updated[0];
  }
}
