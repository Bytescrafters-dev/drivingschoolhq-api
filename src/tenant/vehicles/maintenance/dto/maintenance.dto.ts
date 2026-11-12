import { Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { LKR_AMOUNT_PATTERN } from '../../../../common/money/lkr.js';
import { ISO_DATE_PATTERN } from '../../../../common/time/calendar-date.js';
import { Trim } from '../../../../common/validation/validation-pipe.js';
import { MaintenanceType } from '../../../../generated/prisma/enums.js';
import { MAX_ODOMETER_KM } from '../../dto/vehicles.dto.js';

const COST_MESSAGE =
  'cost must be a decimal string in LKR with at most 2 decimals, e.g. "15000.00"';

/** Fields editable after creation; null clears an optional field. */
class MaintenanceEditableDto {
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(100)
  serviceProvider?: string | null;

  @IsOptional()
  @Matches(LKR_AMOUNT_PATTERN, { message: COST_MESSAGE })
  cost?: string | null;

  @IsOptional()
  @Matches(ISO_DATE_PATTERN, { message: 'nextServiceDate must be YYYY-MM-DD' })
  nextServiceDate?: string | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_ODOMETER_KM)
  nextServiceOdometerKm?: number | null;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(1000)
  notes?: string | null;
}

export class CreateMaintenanceDto extends MaintenanceEditableDto {
  @IsEnum(MaintenanceType)
  maintenanceType!: MaintenanceType;

  @Trim()
  @IsString()
  @Length(1, 1000)
  description!: string;

  /** ISO date-time; defaults to now. */
  @IsOptional()
  @IsISO8601({ strict: true })
  performedAt?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_ODOMETER_KM)
  odometerKm?: number;
}

/** performedAt and odometerKm cannot change (use an odometer correction). */
export class UpdateMaintenanceDto extends MaintenanceEditableDto {
  @IsOptional()
  @IsEnum(MaintenanceType)
  maintenanceType?: MaintenanceType;

  @IsOptional()
  @Trim()
  @IsString()
  @Length(1, 1000)
  description?: string;
}

export class ListMaintenanceQuery {
  @IsOptional()
  @IsEnum(MaintenanceType)
  type?: MaintenanceType;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  pageSize: number = 20;
}
