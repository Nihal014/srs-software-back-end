// Numeric code convention, mirrored by hand in the frontend (batch.model.ts).
export const BATCH_ADJUSTMENT_REASON = {
  Expired: 1,
  Damaged: 2,
  CountCorrection: 3,
  Other: 4,
  // Only ever written by a purchase return, never chosen by hand.
  ReturnedToSupplier: 5,
  // Written by stock transfers (LTO / cancelling one), never chosen by hand.
  TransferredOut: 6,
  TransferCancelled: 7,
} as const;
export type BatchAdjustmentReason = (typeof BATCH_ADJUSTMENT_REASON)[keyof typeof BATCH_ADJUSTMENT_REASON];

/**
 * The reasons that count as writing stock off: someone removed it by hand. Returns to a supplier and transfers between
 * locations also reduce a batch, but the goods are not lost, so they are not write-offs.
 */
export const WRITE_OFF_REASONS: number[] = [
  BATCH_ADJUSTMENT_REASON.Expired,
  BATCH_ADJUSTMENT_REASON.Damaged,
  BATCH_ADJUSTMENT_REASON.CountCorrection,
  BATCH_ADJUSTMENT_REASON.Other,
];
