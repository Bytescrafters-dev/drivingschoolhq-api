import { Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Trim } from '../../../../common/validation/validation-pipe.js';
import { VehicleBookingStatus } from '../../../../generated/prisma/enums.js';
import { MAX_ODOMETER_KM } from '../../dto/vehicles.dto.js';

/** Handover or return of a booked vehicle. */
export class BookingEventDto {
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_ODOMETER_KM)
  odometerKm!: number;

  /** ISO date-time; defaults to now. */
  @IsOptional()
  @IsISO8601({ strict: true })
  at?: string;

  /** Replaces the booking's notes when given (null clears). */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(1000)
  notes?: string | null;
}

export class CancelBookingDto {
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(500)
  reason?: string | null;
}

export class BookingPageQuery {
  @IsOptional()
  @IsEnum(VehicleBookingStatus)
  status?: VehicleBookingStatus;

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
