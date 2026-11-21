import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Pool, RowDataPacket } from 'mysql2/promise';
import { DB_POOL } from '../config/database.module.js';
import { RECEIPT_SOURCE } from '../accounts/accounts.interface.js';
import type { UpsertCustomerDto } from './dto/upsert-customer.dto.js';
import { PLACEHOLDER_CODE_SQL, entityCode } from '../common/code.util.js';
import { searchClause, whereOf } from '../common/search.util.js';
import type { Paged } from '../common/pagination.util.js';

// Totals are derived: what the customer was sold, what they paid (receipts of type "customer payment"
// linked to them), and the difference. Receipts not linked to a customer are not counted here.
const SELECT = `
  SELECT c.*,
         COALESCE((SELECT SUM(s.amount) FROM sales s WHERE s.customer_id = c.id), 0) AS total_sales,
         COALESCE((SELECT SUM(r.amount) FROM receipts r WHERE r.customer_id = c.id AND r.source = ${RECEIPT_SOURCE.SalesPayment}), 0) AS total_received
    FROM customers c`;

function withOutstanding(row: RowDataPacket): Record<string, any> {
  const outstanding = Math.round((Number(row.total_sales) - Number(row.total_received)) * 100) / 100;
  const limit = row.credit_limit === null ? null : Number(row.credit_limit);
  return { ...row, outstanding, over_limit: limit !== null && outstanding > limit };
}

@Injectable()
export class CustomersService {
  constructor(@Inject(DB_POOL) private readonly pool: Pool) {}

  /** Without `paging` this is the plain array (dropdowns need every customer). With `paging` it returns `{rows, total, page, pageSize}`
   * for the Customers screen, filtered by `search` (name, code, contact, phone, email or GSTIN). */
  async findAll(includeInactive: boolean): Promise<Record<string, any>[]>;
  async findAll(includeInactive: boolean, paging: { page: number; pageSize: number; offset: number }, search?: string): Promise<Paged<Record<string, any>>>;
  async findAll(includeInactive: boolean, paging?: { page: number; pageSize: number; offset: number }, search?: string) {
    const s = searchClause(search, ['c.name', 'c.code', 'c.contact_person', 'c.phone', 'c.email', 'c.gstin']);
    const where = whereOf([includeInactive ? '' : 'c.is_active = 1', s.sql]);
    if (!paging) {
      const [rows] = await this.pool.query<RowDataPacket[]>(`${SELECT} ${where} ORDER BY c.name`, s.params);
      return rows.map(withOutstanding);
    }
    const [countRows] = await this.pool.query<RowDataPacket[]>(`SELECT COUNT(*) AS total FROM customers c ${where}`, s.params);
    const [rows] = await this.pool.query<RowDataPacket[]>(`${SELECT} ${where} ORDER BY c.name LIMIT ? OFFSET ?`, [...s.params, paging.pageSize, paging.offset]);
    return { rows: rows.map(withOutstanding), total: Number(countRows[0].total), page: paging.page, pageSize: paging.pageSize };
  }

  async findById(id: number) {
    const [rows] = await this.pool.query<RowDataPacket[]>(`${SELECT} WHERE c.id = ?`, [id]);
    return rows[0] ? withOutstanding(rows[0]) : null;
  }

  private values(dto: UpsertCustomerDto) {
    return [
      dto.name.trim(),
      dto.contactPerson?.trim() || null,
      dto.phone?.trim() || null,
      dto.email?.trim() || null,
      dto.address?.trim() || null,
      dto.gstin?.trim() || null,
      dto.paymentTerms ?? 'Net 15 days',
      dto.creditLimit ?? null,
    ];
  }

  /** The code is CUS-, the first letter of each word of the name and the row id (CUS-HSP-00001). */
  async create(dto: UpsertCustomerDto) {
    const conn = await this.pool.getConnection();
    try {
      await conn.beginTransaction();
      const [result] = await conn.query<any>(
        `INSERT INTO customers (code, name, contact_person, phone, email, address, gstin, payment_terms, credit_limit)
         VALUES (${PLACEHOLDER_CODE_SQL}, ?, ?, ?, ?, ?, ?, ?, ?)`,
        this.values(dto),
      );
      await conn.query('UPDATE customers SET code = ? WHERE id = ?', [entityCode('CUS', dto.name, result.insertId), result.insertId]);
      await conn.commit();
      return (await this.findById(result.insertId))!;
    } catch (err: any) {
      await conn.rollback();
      if (err?.code === 'ER_DUP_ENTRY') throw new ConflictException(`A customer named "${dto.name.trim()}" already exists.`);
      throw err;
    } finally {
      conn.release();
    }
  }

  async update(id: number, dto: UpsertCustomerDto) {
    const existing = await this.findById(id);
    if (!existing) throw new NotFoundException(`Customer ${id} not found`);
    try {
      await this.pool.query(
        `UPDATE customers SET name = ?, contact_person = ?, phone = ?, email = ?, address = ?, gstin = ?,
                payment_terms = ?, credit_limit = ?, is_active = ?
          WHERE id = ?`,
        [...this.values(dto), dto.isActive ?? existing.is_active, id],
      );
    } catch (err: any) {
      if (err?.code === 'ER_DUP_ENTRY') throw new ConflictException(`A customer named "${dto.name.trim()}" already exists.`);
      throw err;
    }
    return (await this.findById(id))!;
  }

  async remove(id: number) {
    const existing = await this.findById(id);
    if (!existing) throw new NotFoundException(`Customer ${id} not found`);
    try {
      await this.pool.query('DELETE FROM customers WHERE id = ?', [id]);
    } catch (err: any) {
      if (err?.code === 'ER_ROW_IS_REFERENCED_2' || err?.code === 'ER_ROW_IS_REFERENCED') {
        throw new ConflictException(`"${existing.name}" has sales or payments recorded and can't be deleted. Deactivate it instead.`);
      }
      throw err;
    }
  }
}
