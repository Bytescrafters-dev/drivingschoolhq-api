import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { ISO_DATE_PATTERN } from '../../../common/time/calendar-date.js';
import { Trim } from '../../../common/validation/validation-pipe.js';
import {
  TRAINING_CERTIFICATE_STATUSES,
  type TrainingCertificateStatus,
} from '../training-certificates/domain/certificate-status.js';
import {
  TransmissionType,
  VehicleStatus,
} from '../../../generated/prisma/enums.js';

/** Plausible range for odometer readings (km). */
export const MAX_ODOMETER_KM = 9_999_999;
export const MIN_YEAR = 1950;
export const MAX_YEAR = new Date().getUTCFullYear() + 1;

export const upper = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim().toUpperCase() : value;

class VehicleFieldsDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_YEAR)
  @Max(MAX_YEAR)
  year?: number | null;

  @IsOptional()
  @IsEnum(TransmissionType)
  transmission?: TransmissionType | null;

  @IsOptional()
  @IsBoolean()
  hasDualControls?: boolean;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(50)
  revenueLicenceNumber?: string | null;

  @IsOptional()
  @Matches(ISO_DATE_PATTERN, {
    message: 'revenueLicenceExpiresOn must be YYYY-MM-DD',
  })
  revenueLicenceExpiresOn?: string | null;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(100)
  insuranceProvider?: string | null;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(50)
  insurancePolicyNumber?: string | null;

  @IsOptional()
  @Matches(ISO_DATE_PATTERN, {
    message: 'insuranceExpiresOn must be YYYY-MM-DD',
  })
  insuranceExpiresOn?: string | null;
}

export class CreateVehicleDto extends VehicleFieldsDto {
  /** Without the province, e.g. CAA-3250, GM-1234, 65-1234. */
  @IsString()
  @Length(1, 20)
  registrationNumber!: string;

  @Transform(upper)
  @IsString()
  @Length(1, 10)
  vehicleClass!: string;

  @Trim()
  @IsString()
  @Length(1, 60)
  make!: string;

  @Trim()
  @IsString()
  @Length(1, 60)
  model!: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_ODOMETER_KM)
  initialOdometerKm?: number;
}

/**
 * Only the given fields change; null clears an optional field (required
 * fields ignore null).
 */
export class UpdateVehicleDto extends VehicleFieldsDto {
  @IsOptional()
  @IsString()
  @Length(1, 20)
  registrationNumber?: string;

  @IsOptional()
  @Transform(upper)
  @IsString()
  @Length(1, 10)
  vehicleClass?: string;

  @IsOptional()
  @Trim()
  @IsString()
  @Length(1, 60)
  make?: string;

  @IsOptional()
  @Trim()
  @IsString()
  @Length(1, 60)
  model?: string;
}

export class SetVehicleStatusDto {
  @IsIn([
    VehicleStatus.ACTIVE,
    VehicleStatus.MAINTENANCE,
    VehicleStatus.UNAVAILABLE,
  ])
  status!: 'ACTIVE' | 'MAINTENANCE' | 'UNAVAILABLE';
}

export class TransferVehicleDto {
  @IsUUID()
  branchId!: string;
}

export class RecordOdometerDto {
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_ODOMETER_KM)
  readingKm!: number;

  /** ISO date-time; defaults to now. */
  @IsOptional()
  @IsISO8601({ strict: true })
  recordedAt?: string;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(500)
  notes?: string;
}

export class CorrectOdometerDto {
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(MAX_ODOMETER_KM)
  readingKm!: number;

  /** Why the reading is being corrected (required). */
  @Trim()
  @IsString()
  @Length(1, 500)
  notes!: string;
}

export class ListVehiclesQuery {
  @IsOptional()
  @IsEnum(VehicleStatus)
  status?: VehicleStatus;

  @IsOptional()
  @Transform(upper)
  @IsString()
  @Length(1, 10)
  vehicleClass?: string;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(100)
  search?: string;

  /**
   * OWN: registered to the branch; BORROWED: on an active loan to it;
   * RENTED_IN: outside vehicles on an active rental to it.
   */
  @IsOptional()
  @IsIn(['OWN', 'BORROWED', 'RENTED_IN'])
  holding?: 'OWN' | 'BORROWED' | 'RENTED_IN';

  /** The DMT training vehicle certificate status today (derived). */
  @IsOptional()
  @IsIn(TRAINING_CERTIFICATE_STATUSES)
  certificateStatus?: TrainingCertificateStatus;

  /** YYYY-MM-DD: the effective certificate expires on or before this day. */
  @IsOptional()
  @Matches(ISO_DATE_PATTERN, {
    message: 'certificateExpiresBy must be YYYY-MM-DD',
  })
  certificateExpiresBy?: string;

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

export class PageQuery {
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

export class ExternalVehicleQuery {
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(100)
  search?: string;
}
