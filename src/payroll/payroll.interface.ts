// Numeric code convention, mirrored by hand in the frontend (payroll.model.ts).
export const PAY_TYPE = {
  Hourly: 1,
  Daily: 2,
} as const;

export type PayType = (typeof PAY_TYPE)[keyof typeof PAY_TYPE];

export interface Staff {
  id: number;
  /** Employee code, generated when the person is added; it does not change. */
  code: string;
  name: string;
  /** Blank only for staff added before designations were recorded. */
  designation: string | null;
  phone: string | null;
  pay_type: PayType;
  pay_rate: number;
  is_active: boolean;
}

export interface DayEntryRow {
  staff_id: number;
  name: string;
  pay_type: PayType;
  pay_rate: number | null;
  entry_id: number | null;
  in_time: string | null;
  out_time: string | null;
  hours: number | null;
  amount: number | null;
}

export interface DaySheet {
  date: string;
  rows: DayEntryRow[];
  total: number | null;
  staffCount: number;
}
