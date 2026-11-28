import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Pool, RowDataPacket } from 'mysql2/promise';
import { DB_POOL } from '../config/database.module.js';
import { ItemsService } from '../items/items.service.js';
import { PurchaseOrdersService } from '../purchase-orders/purchase-orders.service.js';
import { PO_STATUS, PO_STATUS_LABEL, type PoStatus } from '../purchase-orders/po.interface.js';
import type { Paged } from '../common/pagination.util.js';
import { mnemonicFor, shelfLifeDaysFor } from './batch-code.js';
import type { CreateGrnDto } from './dto/create-grn.dto.js';
import type { UpdateGrnDto } from './dto/update-grn.dto.js';
import type { GrnLineDto } from './dto/grn-line.dto.js';
import type { PoolConnection } from 'mysql2/promise';
import { APPROVED_RECEIVED_BY_PO_LINE, GRN_STATUS, GRN_STATUS_LABEL, type GrnStatus } from './grn.interface.js';
import { searchClause, whereOf } from '../common/search.util.js';
import { grnLineReturns, summariseReturns } from '../common/grn-returns.util.js';

const RECEIVABLE_STATUSES: number[] = [PO_STATUS.SentToSupplier, PO_STATUS.PartiallyReceived];

/** Goods can be received against an order that was sent (or part received), or - when it is not marked to be sent to the supplier - as soon as it is approved. */
const isReceivable = (po: { status: number; send_to_supplier: number | boolean }) =>
  RECEIVABLE_STATUSES.includes(po.status) || (po.status === PO_STATUS.Approved && !po.send_to_supplier);

function notReceivableMessage(po: { status: number; send_to_supplier: number | boolean }) {
  if (po.status === PO_STATUS.Approved && po.send_to_supplier) {
    return 'This order is marked to be sent to the supplier. Send it to the supplier first, then goods can be received.';
  }
  return `Cannot raise a GRN against a PO in status ${PO_STATUS_LABEL[po.status as PoStatus]}.`;
}

function toDateStr(d: Date) {
  return d.toISOString().slice(0, 10);
}

@Injectable()
export class GrnService {
  constructor(
    @Inject(DB_POOL) private readonly pool: Pool,
    private readonly items: ItemsService,
    private readonly purchaseOrders: PurchaseOrdersService,
  ) {}

  /** With `paging` omitted, returns the plain array as before; with `paging` set, returns
   * `{rows, total, page, pageSize}` for the paginated GRN list screen. */
  async findAll(): Promise<any[]>;
  async findAll(paging: { page: number; pageSize: number; offset: number }, search?: string, status?: GrnStatus): Promise<Paged<any>>;
  async findAll(paging?: { page: number; pageSize: number; offset: number }, search?: string, status?: GrnStatus) {
    // The unpaged list fills the "pick a GRN" dropdowns for supplier bills and returns, which only apply to goods
    // that have been approved into stock.
    const wanted = paging ? status : GRN_STATUS.Approved;
    const s = searchClause(search, ['g.grn_number', 'po.po_number', 's.name', 's.code']);
    const where = whereOf([wanted ? 'g.status = ?' : '', s.sql]);
    const whereParams = [...(wanted ? [wanted] : []), ...s.params];
    let total: number | null = null;
    if (paging) {
      const [countRows] = await this.pool.query<RowDataPacket[]>(
        `SELECT COUNT(*) AS total FROM grns g
           JOIN purchase_orders po ON po.id = g.purchase_order_id
           JOIN suppliers s ON s.id = po.supplier_id ${where}`,
        whereParams,
      );
      total = Number(countRows[0].total);
    }
    const limitClause = paging ? 'LIMIT ? OFFSET ?' : '';
    const [rows] = await this.pool.query<RowDataPacket[]>(
      `SELECT g.id, g.grn_number, g.status, g.received_date, po.po_number, po.id AS purchase_order_id,
              s.name AS supplier_name,
              SUM(gl.qty_received) AS qty_received,
              SUM(gl.qty_accepted) AS qty_accepted,
              SUM(gl.qty_rejected) AS qty_rejected,
              GROUP_CONCAT(DISTINCT gl.batch_number SEPARATOR ', ') AS batch_numbers
         FROM grns g
         JOIN purchase_orders po ON po.id = g.purchase_order_id
         JOIN suppliers s ON s.id = po.supplier_id
         JOIN grn_lines gl ON gl.grn_id = g.id
         ${where}
        GROUP BY g.id
        ORDER BY g.received_date DESC, g.id DESC
        ${limitClause}`,
      paging ? [...whereParams, paging.pageSize, paging.offset] : whereParams,
    );
    const returned = await grnLineReturns(this.pool, rows.map((r) => r.id));
    const withReturns = rows.map((r) => ({ ...r, ...summariseReturns(returned.filter((x) => x.grn_id === r.id)) }));
    return paging ? { rows: withReturns, total: total!, page: paging.page, pageSize: paging.pageSize } : withReturns;
  }

  async findOne(id: number) {
    const [grnRows] = await this.pool.query<RowDataPacket[]>(
      `SELECT g.*, po.po_number, s.name AS supplier_name, cu.name AS created_by_name, au.name AS approved_by_name
         FROM grns g
         JOIN purchase_orders po ON po.id = g.purchase_order_id
         JOIN suppliers s ON s.id = po.supplier_id
         LEFT JOIN users cu ON cu.id = g.created_by
         LEFT JOIN users au ON au.id = g.approved_by
        WHERE g.id = ?`,
      [id],
    );
    const grn = grnRows[0];
    if (!grn) throw new NotFoundException(`GRN ${id} not found`);

    const [lines] = await this.pool.query<RowDataPacket[]>(
      `SELECT gl.*, i.name AS item_name, i.unit, ic.name AS category_name,
              b.id AS batch_id
         FROM grn_lines gl
         JOIN items i ON i.id = gl.item_id
         LEFT JOIN item_categories ic ON ic.id = i.category_id
         LEFT JOIN batches b ON b.grn_line_id = gl.id AND b.source_batch_id IS NULL
        WHERE gl.grn_id = ?
        ORDER BY gl.id`,
      [id],
    );
    const returned = await grnLineReturns(this.pool, [id]);
    // "Return goods" is only worth offering while some of this receipt is still in stock.
    const [stock] = await this.pool.query<RowDataPacket[]>(
      `SELECT 1 FROM batches b JOIN grn_lines gl ON gl.id = b.grn_line_id
        WHERE gl.grn_id = ? AND (b.qty_received - b.qty_consumed + b.qty_adjusted) > 0 LIMIT 1`,
      [id],
    );
    return {
      ...grn,
      has_returnable_stock: stock.length > 0,
      lines: lines.map((l) => ({ ...l, ...summariseReturns(returned.filter((x) => x.grn_line_id === l.id)) })),
    };
  }

  /**
   * Context for the "New GRN" screen: PO header + each line's outstanding qty and suggested defaults. A PO can have only
   * one receipt that is not yet approved (so one delivery is not entered twice): if there is one, it is returned as
   * `openGrn` and the screen opens it instead.
   */
  async newContext(poId: number) {
    const po = await this.receivablePo(poId);
    const open = await this.openGrnFor(this.pool, poId);
    return { po, openGrn: open, lines: open ? [] : await this.contextLines(poId) };
  }

  /** The same screen for editing a draft: the PO's lines, filled in with what the draft already says. */
  async draftContext(id: number) {
    const [rows] = await this.pool.query<RowDataPacket[]>(
      `SELECT id, grn_number, status, purchase_order_id, remarks, sent_back_reason,
              DATE_FORMAT(received_date, '%Y-%m-%d') AS received_date
         FROM grns WHERE id = ?`,
      [id],
    );
    const grn = rows[0];
    if (!grn) throw new NotFoundException(`GRN ${id} not found`);
    this.requireStatus(grn as any, GRN_STATUS.Draft, 'edit');
    const po = await this.receivablePo(grn.purchase_order_id);
    const [saved] = await this.pool.query<RowDataPacket[]>(
      `SELECT purchase_order_line_id, qty_received, qty_accepted, qty_rejected, rejection_reason,
              DATE_FORMAT(mfg_date, '%Y-%m-%d') AS mfg_date, DATE_FORMAT(expiry_date, '%Y-%m-%d') AS expiry_date
         FROM grn_lines WHERE grn_id = ?`,
      [id],
    );
    const byLine = new Map(saved.map((l) => [l.purchase_order_line_id, l]));
    const lines = (await this.contextLines(grn.purchase_order_id)).map((l: any) => {
      const mine = byLine.get(l.purchase_order_line_id);
      return {
        ...l,
        suggested: mine
          ? {
              qtyReceived: Number(mine.qty_received),
              qtyAccepted: Number(mine.qty_accepted),
              qtyRejected: Number(mine.qty_rejected),
              rejectionReason: mine.rejection_reason ?? '',
              mfgDate: mine.mfg_date,
              expiryDate: mine.expiry_date,
            }
          : { ...l.suggested, qtyReceived: 0, qtyAccepted: 0, qtyRejected: 0 },
      };
    });
    return { po, grn, openGrn: null, lines };
  }

  private async receivablePo(poId: number) {
    const [poRows] = await this.pool.query<RowDataPacket[]>(
      `SELECT po.*, s.name AS supplier_name FROM purchase_orders po
         JOIN suppliers s ON s.id = po.supplier_id WHERE po.id = ?`,
      [poId],
    );
    const po = poRows[0];
    if (!po) throw new NotFoundException(`Purchase order ${poId} not found`);
    if (!isReceivable(po as any)) {
      throw new BadRequestException(notReceivableMessage(po as any));
    }
    return po;
  }

  private async openGrnFor(db: Pool | PoolConnection, poId: number) {
    const [rows] = await db.query<RowDataPacket[]>(
      'SELECT id, grn_number, status FROM grns WHERE purchase_order_id = ? AND status <> ? ORDER BY id LIMIT 1',
      [poId, GRN_STATUS.Approved],
    );
    return rows[0] ?? null;
  }

  private async contextLines(poId: number) {
    const [lines] = await this.pool.query<RowDataPacket[]>(
      `SELECT pol.id AS purchase_order_line_id, pol.item_id, i.code AS item_code, i.name AS item_name,
              i.unit, ic.name AS category_name, pol.qty_ordered, pol.rate,
              COALESCE(rc.qty_received, 0) AS prior_received
         FROM purchase_order_lines pol
         JOIN items i ON i.id = pol.item_id
         LEFT JOIN item_categories ic ON ic.id = i.category_id
         LEFT JOIN (${APPROVED_RECEIVED_BY_PO_LINE}) rc ON rc.purchase_order_line_id = pol.id
        WHERE pol.purchase_order_id = ?
        ORDER BY pol.id`,
      [poId],
    );

    const today = toDateStr(new Date());
    return lines.map((l) => {
      const outstanding = Math.max(0, Number(l.qty_ordered) - Number(l.prior_received));
      const shelfDays = shelfLifeDaysFor(l.item_code);
      const exp = new Date();
      exp.setDate(exp.getDate() + shelfDays);
      return {
        ...l,
        outstanding,
        suggested: {
          qtyReceived: outstanding,
          qtyAccepted: outstanding,
          qtyRejected: 0,
          mfgDate: today,
          expiryDate: toDateStr(exp),
        },
      };
    });
  }

  // ---------------------------------------------------------------------------------------------------------------
  // Draft -> Pending Approval -> Approved. Only approve() touches stock.
  // ---------------------------------------------------------------------------------------------------------------

  /** Saves a new receipt as a draft. Nothing is added to stock. */
  async create(dto: CreateGrnDto, userId: number) {
    const grnId = await this.inTransaction(async (conn) => {
      const po = await this.lockPo(conn, dto.poId);
      const open = await this.openGrnFor(conn, dto.poId);
      if (open) {
        throw new ConflictException(
          `${open.grn_number} for ${po.po_number} is still ${GRN_STATUS_LABEL[open.status as GrnStatus]}. Finish or delete it before entering another receipt.`,
        );
      }
      const poLines = await this.poLines(conn, dto.poId);
      const lines = this.checkLines(dto.lines, poLines, po.po_number);

      const [result] = await conn.query<any>(
        `INSERT INTO grns (grn_number, purchase_order_id, status, received_date, remarks, created_by)
         VALUES ('', ?, ?, ?, ?, ?)`,
        [dto.poId, GRN_STATUS.Draft, dto.receivedDate ?? toDateStr(new Date()), dto.remarks ?? null, userId],
      );
      const id = result.insertId as number;
      const grnNumber = `GRN-${new Date().getFullYear()}-${String(id).padStart(4, '0')}`;
      await conn.query('UPDATE grns SET grn_number = ? WHERE id = ?', [grnNumber, id]);
      await this.insertLines(conn, id, lines, poLines);
      return id;
    });
    return this.findOne(grnId);
  }

  /** Replaces a draft's contents. */
  async update(id: number, dto: UpdateGrnDto) {
    await this.inTransaction(async (conn) => {
      const grn = await this.lockGrn(conn, id);
      this.requireStatus(grn, GRN_STATUS.Draft, 'edit');
      const po = await this.lockPo(conn, grn.purchase_order_id);
      const poLines = await this.poLines(conn, grn.purchase_order_id);
      const lines = this.checkLines(dto.lines, poLines, po.po_number);
      await conn.query(
        'UPDATE grns SET received_date = COALESCE(?, received_date), remarks = COALESCE(?, remarks) WHERE id = ?',
        [dto.receivedDate ?? null, dto.remarks ?? null, id],
      );
      await conn.query('DELETE FROM grn_lines WHERE grn_id = ?', [id]);
      await this.insertLines(conn, id, lines, poLines);
    });
    return this.findOne(id);
  }

  /** Only a draft can be deleted: it never touched stock. */
  async remove(id: number) {
    await this.inTransaction(async (conn) => {
      const grn = await this.lockGrn(conn, id);
      this.requireStatus(grn, GRN_STATUS.Draft, 'delete');
      await conn.query('DELETE FROM grn_lines WHERE grn_id = ?', [id]);
      await conn.query('DELETE FROM grns WHERE id = ?', [id]);
    });
    return { deleted: true };
  }

  async sendForApproval(id: number) {
    await this.inTransaction(async (conn) => {
      const grn = await this.lockGrn(conn, id);
      this.requireStatus(grn, GRN_STATUS.Draft, 'send for approval');
      await conn.query('UPDATE grns SET status = ?, sent_back_reason = NULL WHERE id = ?', [GRN_STATUS.PendingApproval, id]);
    });
    return this.findOne(id);
  }

  /** The approver returns a wrong entry to be corrected, with the reason. */
  async sendBack(id: number, reason: string) {
    await this.inTransaction(async (conn) => {
      const grn = await this.lockGrn(conn, id);
      this.requireStatus(grn, GRN_STATUS.PendingApproval, 'send back');
      await conn.query('UPDATE grns SET status = ?, sent_back_reason = ? WHERE id = ?', [GRN_STATUS.Draft, reason.trim(), id]);
    });
    return this.findOne(id);
  }

  /** The receipt becomes final: stock batches, the item's average cost and the order's received status. */
  async approve(id: number, userId: number) {
    await this.inTransaction(async (conn) => {
      const grn = await this.lockGrn(conn, id);
      this.requireStatus(grn, GRN_STATUS.PendingApproval, 'approve');
      const po = await this.lockPo(conn, grn.purchase_order_id);

      const [lines] = await conn.query<RowDataPacket[]>(
        `SELECT id, purchase_order_line_id, item_id, qty_received, qty_accepted, batch_number,
                DATE_FORMAT(mfg_date, '%Y-%m-%d') AS mfg_date, DATE_FORMAT(expiry_date, '%Y-%m-%d') AS expiry_date
           FROM grn_lines WHERE grn_id = ? ORDER BY id`,
        [id],
      );
      // Checked again here: what is outstanding may have changed since the draft was entered.
      const poLines = await this.poLines(conn, grn.purchase_order_id);
      for (const l of lines) {
        const pol = poLines.get(l.purchase_order_line_id)!;
        const outstanding = Math.max(0, Number(pol.qty_ordered) - Number(pol.prior_received));
        if (Number(l.qty_received) > outstanding) {
          throw new ConflictException(
            `${pol.item_code}: received ${Number(l.qty_received)} now exceeds outstanding ${outstanding} on ${po.po_number}. Send the GRN back to be corrected.`,
          );
        }
      }

      // Received stock goes to the PO's delivery location; if that name no longer matches a location
      // (it was renamed), it falls back to the first active one.
      const [locRows] = await conn.query<RowDataPacket[]>(
        `SELECT id FROM delivery_locations
          ORDER BY (name = ?) DESC, is_active DESC, id LIMIT 1`,
        [po.delivery_location],
      );
      const locationId = locRows[0]?.id as number | undefined;
      if (!locationId) throw new BadRequestException('Add a stock location before receiving goods.');

      for (const l of lines) {
        if (Number(l.qty_accepted) <= 0) continue;
        const pol = poLines.get(l.purchase_order_line_id)!;
        await conn.query(
          `INSERT INTO batches (batch_number, item_id, location_id, grn_line_id, qty_received, mfg_date, expiry_date)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [l.batch_number, l.item_id, locationId, l.id, l.qty_accepted, l.mfg_date, l.expiry_date],
        );
        // What was accepted before this line: approved receipts, plus the earlier lines of this one.
        const [priorRows] = await conn.query<RowDataPacket[]>(
          `SELECT COALESCE(SUM(gl.qty_accepted), 0) AS prior
             FROM grn_lines gl JOIN grns g ON g.id = gl.grn_id
            WHERE gl.item_id = ? AND ((g.status = ? AND g.id <> ?) OR (g.id = ? AND gl.id < ?))`,
          [l.item_id, GRN_STATUS.Approved, id, id, l.id],
        );
        await this.items.applyWeightedAverageReceipt(
          conn,
          l.item_id,
          Number(priorRows[0].prior),
          Number(l.qty_accepted),
          Number(pol.rate),
        );
      }

      await conn.query('UPDATE grns SET status = ?, approved_by = ?, approved_at = NOW() WHERE id = ?', [
        GRN_STATUS.Approved, userId, id,
      ]);
      // After the status change, so this receipt is counted.
      await this.purchaseOrders.recomputeReceivedStatus(conn, grn.purchase_order_id);
    });
    return this.findOne(id);
  }

  private async inTransaction<T>(work: (conn: PoolConnection) => Promise<T>): Promise<T> {
    const conn = await this.pool.getConnection();
    try {
      await conn.beginTransaction();
      const result = await work(conn);
      await conn.commit();
      return result;
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  }

  private async lockGrn(conn: PoolConnection, id: number) {
    const [rows] = await conn.query<RowDataPacket[]>(
      'SELECT id, grn_number, status, purchase_order_id FROM grns WHERE id = ? FOR UPDATE',
      [id],
    );
    if (!rows[0]) throw new NotFoundException(`GRN ${id} not found`);
    return rows[0] as unknown as { id: number; grn_number: string; status: GrnStatus; purchase_order_id: number };
  }

  private requireStatus(grn: { grn_number: string; status: GrnStatus }, expected: GrnStatus, action: string) {
    if (grn.status !== expected) {
      throw new ConflictException(
        `Cannot ${action} ${grn.grn_number}: it is ${GRN_STATUS_LABEL[grn.status]}, not ${GRN_STATUS_LABEL[expected]}.`,
      );
    }
  }

  private async lockPo(conn: PoolConnection, poId: number) {
    const [poRows] = await conn.query<RowDataPacket[]>('SELECT * FROM purchase_orders WHERE id = ? FOR UPDATE', [poId]);
    const po = poRows[0];
    if (!po) throw new NotFoundException(`Purchase order ${poId} not found`);
    if (!isReceivable(po as any)) {
      throw new ConflictException(notReceivableMessage(po as any));
    }
    return po;
  }

  private async poLines(conn: PoolConnection, poId: number) {
    const [rows] = await conn.query<RowDataPacket[]>(
      `SELECT pol.id, pol.item_id, pol.qty_ordered, pol.rate, i.code AS item_code,
              COALESCE(rc.qty_received, 0) AS prior_received
         FROM purchase_order_lines pol
         JOIN items i ON i.id = pol.item_id
         LEFT JOIN (${APPROVED_RECEIVED_BY_PO_LINE}) rc ON rc.purchase_order_line_id = pol.id
        WHERE pol.purchase_order_id = ?`,
      [poId],
    );
    return new Map(rows.map((r) => [r.id as number, r]));
  }

  /** The lines with something received, after checking each against the order. */
  private checkLines(all: GrnLineDto[], poLines: Map<number, RowDataPacket>, poNumber: string) {
    const lines = all.filter((l) => l.qtyReceived > 0);
    if (!lines.length) {
      throw new BadRequestException('Enter a received quantity on at least one line.');
    }
    if (new Set(lines.map((l) => l.purchaseOrderLineId)).size !== lines.length) {
      throw new BadRequestException('An order line can only appear once on a GRN.');
    }
    for (const l of lines) {
      const pol = poLines.get(l.purchaseOrderLineId);
      if (!pol) {
        throw new BadRequestException(`Line ${l.purchaseOrderLineId} does not belong to ${poNumber}.`);
      }
      const outstanding = Math.max(0, Number(pol.qty_ordered) - Number(pol.prior_received));
      if (l.qtyReceived > outstanding) {
        throw new BadRequestException(
          `${pol.item_code}: received ${l.qtyReceived} exceeds outstanding ${outstanding} on ${poNumber}.`,
        );
      }
      if (Math.abs(l.qtyAccepted + l.qtyRejected - l.qtyReceived) > 0.0005) {
        throw new BadRequestException(
          `${pol.item_code}: accepted + rejected (${l.qtyAccepted + l.qtyRejected}) must equal received (${l.qtyReceived}).`,
        );
      }
      if (l.qtyRejected > 0 && !l.rejectionReason?.trim()) {
        throw new BadRequestException(`${pol.item_code}: a rejection reason is required.`);
      }
    }
    return lines;
  }

  private async insertLines(conn: PoolConnection, grnId: number, lines: GrnLineDto[], poLines: Map<number, RowDataPacket>) {
    for (const l of lines) {
      const pol = poLines.get(l.purchaseOrderLineId)!;
      const [glResult] = await conn.query<any>(
        `INSERT INTO grn_lines
           (grn_id, purchase_order_line_id, item_id, qty_received, qty_accepted, qty_rejected,
            rejection_reason, batch_number, mfg_date, expiry_date)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          grnId, pol.id, pol.item_id, l.qtyReceived, l.qtyAccepted, l.qtyRejected,
          l.qtyRejected > 0 ? l.rejectionReason!.trim() : null,
          '', l.mfgDate, l.expiryDate,
        ],
      );
      const grnLineId = glResult.insertId;
      const batchNumber =
        l.batchNumber?.trim() ||
        `BN-${mnemonicFor(pol.item_code)}-${l.mfgDate.replace(/-/g, '')}-${grnLineId}`;
      await conn.query('UPDATE grn_lines SET batch_number = ? WHERE id = ?', [batchNumber, grnLineId]);
    }
  }
}
