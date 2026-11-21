export interface Supplier {
  id: number;
  /** Generated when the supplier is created: VEN-<first letter of each name word>-<number>, e.g. VEN-MMT-00003. */
  code: string;
  name: string;
  contact_person: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  gstin: string | null;
  pan: string | null;
  payment_terms: string;
  is_active: boolean;
}
