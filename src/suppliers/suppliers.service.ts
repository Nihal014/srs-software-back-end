import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Pool, RowDataPacket } from 'mysql2/promise';
import { DB_POOL } from '../config/database.module.js';
import type { Supplier } from './supplier.interface.js';
import type { UpsertSupplierDto } from './dto/upsert-supplier.dto.js';
import type { Paged } from '../common/pagination.util.js';
import { PLACEHOLDER_CODE_SQL, entityCode } from '../common/code.util.js';

type Paging = { page: number; pageSize: number; offset: number };

@Injectable()
export class SuppliersService {
  constructor(@Inject(DB_POOL) private readonly pool: Pool) {}

  async findAll(): Promise<Supplier[]> {
    const [rows] = await this.pool.query<(Supplier & RowDataPacket)[]>(
      'SELECT * FROM suppliers WHERE is_active = 1 ORDER BY name',
    );
    return rows;
  }

  /** With `paging` omitted this is the plain array (the Purchase Invoices filter needs every supplier). With `paging`
   * set it returns `{rows, total, page, pageSize}` for the Vendors screen, optionally filtered by `search`, which
   * matches the name or the code anywhere in the text (case-insensitive; % and _ typed by the user are literal). */
  async findAllForAdmin(): Promise<Supplier[]>;
  async findAllForAdmin(paging: Paging, search?: string): Promise<Paged<Supplier>>;
  async findAllForAdmin(paging?: Paging, search?: string): Promise<Supplier[] | Paged<Supplier>> {
    if (!paging) {
      const [rows] = await this.pool.query<(Supplier & RowDataPacket)[]>('SELECT * FROM suppliers ORDER BY name');
      return rows;
    }
    const term = search?.trim();
    const where = term ? 'WHERE name LIKE ? OR code LIKE ?' : '';
    const like = term ? `%${term.replace(/[\\%_]/g, (ch) => '\\' + ch)}%` : '';
    const whereParams = term ? [like, like] : [];
    const [countRows] = await this.pool.query<RowDataPacket[]>(`SELECT COUNT(*) AS total FROM suppliers ${where}`, whereParams);
    const [rows] = await this.pool.query<(Supplier & RowDataPacket)[]>(
      `SELECT * FROM suppliers ${where} ORDER BY name LIMIT ? OFFSET ?`,
      [...whereParams, paging.pageSize, paging.offset],
    );
    return { rows, total: Number(countRows[0].total), page: paging.page, pageSize: paging.pageSize };
  }

  async findById(id: number): Promise<Supplier | null> {
    const [rows] = await this.pool.query<(Supplier & RowDataPacket)[]>(
      'SELECT * FROM suppliers WHERE id = ?',
      [id],
    );
    return rows[0] ?? null;
  }

  /**
   * The code is VEN-, the first letter of each word of the name and the supplier's own row id (VEN-MMT-00003),
   * so the number counts up by one and can never repeat, even when two are saved at once.
   */
  async create(dto: UpsertSupplierDto): Promise<Supplier> {
    const conn = await this.pool.getConnection();
    try {
      await conn.beginTransaction();
      // A throw-away unique value stands in for the code until the row id is known.
      const [result] = await conn.query<any>(
        `INSERT INTO suppliers (code, name, contact_person, phone, email, address, gstin, pan, payment_terms)
         VALUES (${PLACEHOLDER_CODE_SQL}, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          dto.name.trim(),
          dto.contactPerson ?? null,
          dto.phone ?? null,
          dto.email ?? null,
          dto.address ?? null,
          dto.gstin ?? null,
          dto.pan ?? null,
          dto.paymentTerms ?? 'Net 15 days',
        ],
      );
      await conn.query('UPDATE suppliers SET code = ? WHERE id = ?', [entityCode('VEN', dto.name, result.insertId), result.insertId]);
      await conn.commit();
      return (await this.findById(result.insertId))!;
    } catch (err: any) {
      await conn.rollback();
      if (err?.code === 'ER_DUP_ENTRY') {
        throw new ConflictException(`A supplier named "${dto.name.trim()}" already exists.`);
      }
      throw err;
    } finally {
      conn.release();
    }
  }

  async update(id: number, dto: UpsertSupplierDto): Promise<Supplier> {
    const existing = await this.findById(id);
    if (!existing) throw new NotFoundException(`Supplier ${id} not found`);

    await this.pool.query(
      `UPDATE suppliers SET name = ?, contact_person = ?, phone = ?, email = ?, address = ?,
              gstin = ?, pan = ?, payment_terms = ?, is_active = ?
        WHERE id = ?`,
      [
        dto.name.trim(),
        dto.contactPerson ?? null,
        dto.phone ?? null,
        dto.email ?? null,
        dto.address ?? null,
        dto.gstin ?? null,
        dto.pan ?? null,
        dto.paymentTerms ?? existing.payment_terms,
        dto.isActive ?? existing.is_active,
        id,
      ],
    );
    return (await this.findById(id))!;
  }

  async remove(id: number): Promise<void> {
    const existing = await this.findById(id);
    if (!existing) throw new NotFoundException(`Supplier ${id} not found`);
    try {
      await this.pool.query('DELETE FROM suppliers WHERE id = ?', [id]);
    } catch (err: any) {
      if (err?.code === 'ER_ROW_IS_REFERENCED_2' || err?.code === 'ER_ROW_IS_REFERENCED') {
        throw new ConflictException(
          `"${existing.name}" has purchase order history and can't be deleted — deactivate it instead.`,
        );
      }
      throw err;
    }
  }
}
