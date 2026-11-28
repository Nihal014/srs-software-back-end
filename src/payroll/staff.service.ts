import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Pool, RowDataPacket } from 'mysql2/promise';
import { DB_POOL } from '../config/database.module.js';
import type { Staff } from './payroll.interface.js';
import type { UpsertStaffDto } from './dto/upsert-staff.dto.js';
import { entityCode, PLACEHOLDER_CODE_SQL } from '../common/code.util.js';

@Injectable()
export class StaffService {
  constructor(@Inject(DB_POOL) private readonly pool: Pool) {}

  async findAll(includeInactive: boolean): Promise<Staff[]> {
    const [rows] = await this.pool.query<(Staff & RowDataPacket)[]>(
      `SELECT * FROM staff ${includeInactive ? '' : 'WHERE is_active = 1'} ORDER BY name`,
    );
    return rows;
  }

  async findById(id: number): Promise<Staff | null> {
    const [rows] = await this.pool.query<(Staff & RowDataPacket)[]>('SELECT * FROM staff WHERE id = ?', [id]);
    return rows[0] ?? null;
  }

  // The employee code carries the new row's id, so the row is saved with a stand-in first, in one transaction.
  async create(dto: UpsertStaffDto): Promise<Staff> {
    const conn = await this.pool.getConnection();
    let id: number;
    try {
      await conn.beginTransaction();
      const [result] = await conn.query<any>(
        `INSERT INTO staff (code, name, designation, phone, pay_type, pay_rate, is_active)
         VALUES (${PLACEHOLDER_CODE_SQL}, ?, ?, ?, ?, ?, ?)`,
        [dto.name.trim(), dto.designation, dto.phone?.trim() || null, dto.payType, dto.payRate, dto.isActive ?? true],
      );
      id = result.insertId;
      await conn.query('UPDATE staff SET code = ? WHERE id = ?', [entityCode('EMP', dto.name, id), id]);
      await conn.commit();
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
    return (await this.findById(id))!;
  }

  // Changing the rate only affects future entries: past days keep the amount they were saved with.
  async update(id: number, dto: UpsertStaffDto): Promise<Staff> {
    const existing = await this.findById(id);
    if (!existing) throw new NotFoundException(`Staff ${id} not found`);
    await this.pool.query(
      'UPDATE staff SET name = ?, designation = ?, phone = ?, pay_type = ?, pay_rate = ?, is_active = ? WHERE id = ?',
      [dto.name.trim(), dto.designation, dto.phone?.trim() || null, dto.payType, dto.payRate, dto.isActive ?? existing.is_active, id],
    );
    return (await this.findById(id))!;
  }

  async remove(id: number): Promise<void> {
    const existing = await this.findById(id);
    if (!existing) throw new NotFoundException(`Staff ${id} not found`);
    try {
      await this.pool.query('DELETE FROM staff WHERE id = ?', [id]);
    } catch (err: any) {
      if (err?.code === 'ER_ROW_IS_REFERENCED_2' || err?.code === 'ER_ROW_IS_REFERENCED') {
        throw new ConflictException(`"${existing.name}" has attendance history and can't be deleted — deactivate instead.`);
      }
      throw err;
    }
  }
}
