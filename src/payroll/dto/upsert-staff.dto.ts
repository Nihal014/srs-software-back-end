import { IsBoolean, IsIn, IsNumber, IsOptional, IsString, MaxLength, Min, MinLength } from 'class-validator';
import { Transform } from 'class-transformer';
import { PAY_TYPE } from '../payroll.interface.js';

export class UpsertStaffDto {
  @IsString()
  @MinLength(2)
  name!: string;

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(2)
  @MaxLength(80)
  designation!: string;

  @IsOptional()
  @IsString()
  phone?: string;

  @IsIn(Object.values(PAY_TYPE))
  payType!: number;

  @IsNumber()
  @Min(0)
  payRate!: number;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
