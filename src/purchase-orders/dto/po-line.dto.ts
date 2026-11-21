import { IsInt, IsNumber, IsPositive, Min } from 'class-validator';

export class PoLineDto {
  @IsInt()
  itemId!: number;

  @IsNumber()
  @IsPositive()
  qtyOrdered!: number;

  // Up to 6 decimals: a net-price order (10 kg for Rs 2000) works the unit rate out from the total.
  @IsNumber({ maxDecimalPlaces: 6 })
  @Min(0)
  rate!: number;


  @IsNumber()
  @Min(0)
  taxPercent: number = 0;

  @IsNumber()
  @Min(0)
  discount: number = 0;
}
