import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { AppError } from '../../../common/errors/app-error.js';
import { LKR_AMOUNT_PATTERN } from '../../../common/money/lkr.js';
import {
  ISO_DATE_PATTERN,
  parseIsoDate,
} from '../../../common/time/calendar-date.js';
import { Trim } from '../../../common/validation/validation-pipe.js';
import { LearnerPeriodContinuity } from '../../../generated/prisma/enums.js';
import type { EntitlementInput } from '../domain/permit-rules.js';
import type {
  ContinuityInput,
  CorrectionInput,
  FeeInput,
  RecordPermitInput,
  StatusChangeInput,
  SubsequentPermitInput,
} from '../learner-permits.service.js';

const DATE = { message: 'must be a calendar date (YYYY-MM-DD)' };
/** Present and not null (null clears an optional field in corrections). */
const nullable = (_: unknown, value: unknown) =>
  value !== null && value !== undefined;

export class EntitlementDto {
  @IsUUID()
  applicationVehicleClassId!: string;

  /** The date the DMT issued this class (may differ from the document). */
  @Matches(ISO_DATE_PATTERN, DATE)
  entitlementIssuedDate!: string;

  /** A class-specific official expiry, if printed. */
  @IsOptional()
  @Matches(ISO_DATE_PATTERN, DATE)
  entitlementExpiryDate?: string;

  /** Default NEW_PERIOD (the learner period starts on the class issue date). */
  @IsOptional()
  @IsIn(Object.values(LearnerPeriodContinuity))
  continuity?: LearnerPeriodContinuity;

  /** CONTINUED only: the earlier start the DMT recognises. */
  @IsOptional()
  @Matches(ISO_DATE_PATTERN, DATE)
  recognisedLearnerSinceDate?: string;

  /** CONTINUED: how the DMT confirmed it. */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(200)
  continuityReference?: string;

  /** Restriction wording as printed on the permit. */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(500)
  officialRestrictions?: string;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(1000)
  notes?: string;
}

class PermitFieldsDto {
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(50)
  permitNumber?: string;

  @Matches(ISO_DATE_PATTERN, DATE)
  issuedDate!: string;

  @Matches(ISO_DATE_PATTERN, DATE)
  expiryDate!: string;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(200)
  issuingOffice?: string;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(1000)
  notes?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => EntitlementDto)
  entitlements!: EntitlementDto[];

  /** An uploaded copy (APPLICATION_DOCUMENT upload). */
  @IsOptional()
  @IsUUID()
  fileId?: string;
}

export class ReasonDto {
  @Trim()
  @IsString()
  @Length(1, 500)
  reason!: string;
}

export class RecordPermitDto extends PermitFieldsDto {
  @IsUUID()
  requestId!: string;

  @IsIn(['INITIAL', 'ADDITIONAL_CLASS'])
  issuanceType!: 'INITIAL' | 'ADDITIONAL_CLASS';

  /** Needed when no written test pass is recorded before the issue date. */
  @IsOptional()
  @ValidateNested()
  @Type(() => ReasonDto)
  prerequisiteReconciliation?: ReasonDto;
}

export class FeeDto {
  /** The extra agreed amount, e.g. "1000" or "1000.00". */
  @Matches(LKR_AMOUNT_PATTERN, { message: 'amount must be an LKR amount' })
  amount!: string;

  @Type(() => Number)
  @IsInt()
  @Min(0)
  expectedFinancialSequence!: number;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(1000)
  notes?: string;
}

export class SubsequentPermitDto extends PermitFieldsDto {
  @IsUUID()
  requestId!: string;

  @IsIn(['EXTENSION', 'REPLACEMENT', 'REISSUE'])
  issuanceType!: 'EXTENSION' | 'REPLACEMENT' | 'REISSUE';

  /** WHOLE_PERMIT: the earlier document is replaced as a whole. */
  @IsIn(['WHOLE_PERMIT', 'SELECTED_CLASSES'])
  scope!: 'WHOLE_PERMIT' | 'SELECTED_CLASSES';

  @IsOptional()
  @ValidateNested()
  @Type(() => FeeDto)
  priceChange?: FeeDto;
}

export class EndorseDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => EntitlementDto)
  entitlements!: EntitlementDto[];
}

export class ContinuityDto {
  @IsIn(['NEW_PERIOD', 'CONTINUED'])
  continuity!: 'NEW_PERIOD' | 'CONTINUED';

  @IsOptional()
  @Matches(ISO_DATE_PATTERN, DATE)
  recognisedLearnerSinceDate?: string;

  /** How the DMT confirmed it. */
  @Trim()
  @IsString()
  @Length(1, 200)
  reference!: string;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(1000)
  notes?: string;
}

export class AttachFileDto {
  @IsUUID()
  fileId!: string;
}

export class EntitlementCorrectionDto {
  @IsUUID()
  entitlementId!: string;

  /** The entitlement's `version` as loaded. */
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @IsOptional()
  @Matches(ISO_DATE_PATTERN, DATE)
  entitlementIssuedDate?: string;

  @ValidateIf(nullable)
  @Matches(ISO_DATE_PATTERN, DATE)
  entitlementExpiryDate?: string | null;

  @IsOptional()
  @IsIn(Object.values(LearnerPeriodContinuity))
  continuity?: LearnerPeriodContinuity;

  @ValidateIf(nullable)
  @Matches(ISO_DATE_PATTERN, DATE)
  recognisedLearnerSinceDate?: string | null;

  @ValidateIf(nullable)
  @Trim()
  @IsString()
  @MaxLength(200)
  continuityReference?: string | null;

  @ValidateIf(nullable)
  @Trim()
  @IsString()
  @MaxLength(500)
  officialRestrictions?: string | null;

  @ValidateIf(nullable)
  @Trim()
  @IsString()
  @MaxLength(1000)
  notes?: string | null;
}

export class CorrectPermitDto extends ReasonDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @ValidateIf(nullable)
  @Trim()
  @IsString()
  @MaxLength(50)
  permitNumber?: string | null;

  @IsOptional()
  @Matches(ISO_DATE_PATTERN, DATE)
  issuedDate?: string;

  @IsOptional()
  @Matches(ISO_DATE_PATTERN, DATE)
  expiryDate?: string;

  @ValidateIf(nullable)
  @Trim()
  @IsString()
  @MaxLength(200)
  issuingOffice?: string | null;

  @ValidateIf(nullable)
  @Trim()
  @IsString()
  @MaxLength(1000)
  notes?: string | null;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => EntitlementCorrectionDto)
  entitlements?: EntitlementCorrectionDto[];
}

export class StatusChangeDto extends ReasonDto {
  @IsIn(['CANCELLED', 'REVOKED'])
  status!: 'CANCELLED' | 'REVOKED';

  /** The official effective date, when known. */
  @IsOptional()
  @Matches(ISO_DATE_PATTERN, DATE)
  effectiveDate?: string;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(100)
  authorityReference?: string;

  /** Only these classes (default: the whole permit). */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsUUID('all', { each: true })
  entitlementIds?: string[];
}

export class DateQuery {
  /** The date to evaluate (default: today in Asia/Colombo). */
  @IsOptional()
  @Matches(ISO_DATE_PATTERN, DATE)
  date?: string;
}

// -- conversions -------------------------------------------------------------

export function calendarDate(value: string): Date;
export function calendarDate(value: string | undefined): Date | undefined;
export function calendarDate(value: string | undefined): Date | undefined {
  if (value === undefined) return undefined;
  try {
    return parseIsoDate(value);
  } catch {
    throw new AppError('BAD_REQUEST', 'INVALID_DATE', `Invalid date: ${value}`);
  }
}

/** undefined stays undefined (unchanged); null clears. */
function nullableDate(
  value: string | null | undefined,
): Date | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  return calendarDate(value);
}

export function toEntitlementInput(dto: EntitlementDto): EntitlementInput {
  return {
    applicationVehicleClassId: dto.applicationVehicleClassId,
    entitlementIssuedDate: calendarDate(dto.entitlementIssuedDate),
    entitlementExpiryDate: calendarDate(dto.entitlementExpiryDate) ?? null,
    continuity: dto.continuity ?? null,
    recognisedLearnerSinceDate:
      calendarDate(dto.recognisedLearnerSinceDate) ?? null,
    continuityReference: dto.continuityReference ?? null,
    officialRestrictions: dto.officialRestrictions ?? null,
    notes: dto.notes ?? null,
  };
}

export function toRecordInput(dto: RecordPermitDto): RecordPermitInput {
  return {
    requestId: dto.requestId,
    issuanceType: dto.issuanceType,
    permitNumber: dto.permitNumber,
    issuedDate: calendarDate(dto.issuedDate),
    expiryDate: calendarDate(dto.expiryDate),
    issuingOffice: dto.issuingOffice,
    notes: dto.notes,
    entitlements: dto.entitlements.map(toEntitlementInput),
    fileId: dto.fileId ?? null,
    prerequisiteReconciliation: dto.prerequisiteReconciliation ?? null,
  };
}

export function toSubsequentInput(
  dto: SubsequentPermitDto,
): SubsequentPermitInput {
  return {
    requestId: dto.requestId,
    issuanceType: dto.issuanceType,
    scope: dto.scope,
    permitNumber: dto.permitNumber,
    issuedDate: calendarDate(dto.issuedDate),
    expiryDate: calendarDate(dto.expiryDate),
    issuingOffice: dto.issuingOffice,
    notes: dto.notes,
    entitlements: dto.entitlements.map(toEntitlementInput),
    fileId: dto.fileId ?? null,
    priceChange: dto.priceChange ? toFeeInput(dto.priceChange) : null,
  };
}

export function toFeeInput(dto: FeeDto): FeeInput {
  return {
    amount: dto.amount,
    expectedFinancialSequence: dto.expectedFinancialSequence,
    notes: dto.notes ?? null,
  };
}

export function toContinuityInput(dto: ContinuityDto): ContinuityInput {
  return {
    continuity: dto.continuity,
    recognisedLearnerSinceDate:
      calendarDate(dto.recognisedLearnerSinceDate) ?? null,
    reference: dto.reference,
    notes: dto.notes ?? null,
  };
}

export function toCorrectionInput(dto: CorrectPermitDto): CorrectionInput {
  return {
    expectedVersion: dto.expectedVersion,
    reason: dto.reason,
    permitNumber: dto.permitNumber,
    issuedDate: calendarDate(dto.issuedDate),
    expiryDate: calendarDate(dto.expiryDate),
    issuingOffice: dto.issuingOffice,
    notes: dto.notes,
    entitlements: dto.entitlements?.map((e) => ({
      entitlementId: e.entitlementId,
      expectedVersion: e.expectedVersion,
      entitlementIssuedDate: calendarDate(e.entitlementIssuedDate),
      entitlementExpiryDate: nullableDate(e.entitlementExpiryDate),
      continuity: e.continuity,
      recognisedLearnerSinceDate: nullableDate(e.recognisedLearnerSinceDate),
      continuityReference: e.continuityReference,
      officialRestrictions: e.officialRestrictions,
      notes: e.notes,
    })),
  };
}

export function toStatusChangeInput(dto: StatusChangeDto): StatusChangeInput {
  return {
    status: dto.status,
    effectiveDate: calendarDate(dto.effectiveDate) ?? null,
    authorityReference: dto.authorityReference ?? null,
    reason: dto.reason,
    entitlementIds: dto.entitlementIds ?? null,
  };
}
