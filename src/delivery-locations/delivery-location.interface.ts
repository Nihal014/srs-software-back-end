export interface DeliveryLocation {
  id: number;
  /** Generated when the location is created: STK-<first letter of each name word>-<number>. */
  code: string;
  name: string;
  is_active: boolean;
  is_production: boolean;
}
