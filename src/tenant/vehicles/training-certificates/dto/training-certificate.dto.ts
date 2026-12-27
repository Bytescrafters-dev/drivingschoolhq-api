import { Type } from 'class-transformer';
import {
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { ISO_DATE_PATTERN } from '../../../../common/time/calendar-date.js';
import { Trim } from '../../../../common/validation/validation-pipe.js';

const date = (field: string) =>
  Matches(ISO_DATE_PATTERN, { message: `${field} must be YYYY-MM-DD` });

/**
 * A DMT training vehicle certificate as printed. No file fields: scans are
 * not stored. Status, actor and times are derived on the server.
 */
export class RecordTrainingCertificateDto {
  /** Client-generated per form submission: a retry returns the same record. */
  @IsUUID()
  requestId!: string;

  /** Optional (not every certificate shows one); blank = none. */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(50)
  certificateNumber?: string | null;

  @IsOptional()
  @date('inspectionDate')
  inspectionDate?: string | null;

  /** Not in the future. */
  @date('issuedDate')
  issuedDate!: string;

  /** The last valid day; may already be past (recording history). */
  @date('expiryDate')
  expiryDate!: string;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(1000)
  notes?: string | null;
}

/**
 * A data-entry correction (a renewal is a new record). Omitted fields stay;
 * null clears an optional field (number, inspection date, notes).
 */
export class CorrectTrainingCertificateDto {
  /** The record's current version (stale → 409). */
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @Trim()
  @IsString()
  @Length(1, 500)
  reason!: string;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(50)
  certificateNumber?: string | null;

  @IsOptional()
  @date('inspectionDate')
  inspectionDate?: string | null;

  /** Omit to keep; null is refused (the date is required). */
  @ValidateIf((_, value) => value !== undefined)
  @date('issuedDate')
  issuedDate?: string;

  /** Omit to keep; null is refused (the date is required). */
  @ValidateIf((_, value) => value !== undefined)
  @date('expiryDate')
  expiryDate?: string;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(1000)
  notes?: string | null;
}

/** Entered in error: kept for history, excluded from the status. */
export class VoidTrainingCertificateDto {
  @Trim()
  @IsString()
  @Length(1, 500)
  reason!: string;
}

export class ListTrainingCertificatesQuery {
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
