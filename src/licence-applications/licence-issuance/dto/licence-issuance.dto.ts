import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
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
import { ISO_DATE_PATTERN } from '../../../common/time/calendar-date.js';
import { Trim } from '../../../common/validation/validation-pipe.js';
import { FinancialSettlementDto } from '../../applications/dto/licence-application.dto.js';
import { calendarDate } from '../../written-tests/dto/written-test.dto.js';
import type {
  CorrectIssuanceInput,
  IssuanceClassInput,
  RecordIssuanceInput,
} from '../licence-issuance.service.js';

const DATE = { message: 'must be a calendar date (YYYY-MM-DD)' };
/** Present and not null (null clears an optional value). */
const given = (_: unknown, value: unknown) =>
  value !== null && value !== undefined;

export class IssuanceClassDto {
  @IsUUID()
  applicationVehicleClassId!: string;

  /** The endorsed learner permit entitlement (default: the current one). */
  @ValidateIf(given)
  @IsUUID()
  learnerPermitEntitlementId?: string | null;

  /** This class's own endorsement date, when it differs. */
  @ValidateIf(given)
  @Matches(ISO_DATE_PATTERN, DATE)
  endorsedDate?: string | null;
}

export class RecordIssuanceDto {
  @IsOptional()
  @IsUUID()
  requestId?: string;

  /** Must be true: the DMT actually endorsed the learner permit. */
  @IsBoolean()
  confirmedEndorsedLearnerPermit!: boolean;

  /** The official date (the endorsement completing current coverage). */
  @Matches(ISO_DATE_PATTERN, DATE)
  issuedDate!: string;

  /** Only when officially stated. */
  @ValidateIf(given)
  @Matches(ISO_DATE_PATTERN, DATE)
  expiryDate?: string | null;

  @ValidateIf(given)
  @Trim()
  @IsString()
  @MaxLength(100)
  officialReference?: string | null;

  @ValidateIf(given)
  @Trim()
  @IsString()
  @MaxLength(1000)
  notes?: string | null;

  /** Exactly the classes the application still requests. */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => IssuanceClassDto)
  classes!: IssuanceClassDto[];

  /** Optional uploaded scan (APPLICATION_DOCUMENT purpose). */
  @ValidateIf(given)
  @IsUUID()
  fileId?: string | null;
}

export class AttachIssuanceDocumentDto {
  @IsUUID()
  fileId!: string;
}

export class CorrectIssuanceDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @Trim()
  @IsString()
  @Length(1, 1000)
  reason!: string;

  @IsOptional()
  @Matches(ISO_DATE_PATTERN, DATE)
  issuedDate?: string;

  @ValidateIf(given)
  @Matches(ISO_DATE_PATTERN, DATE)
  expiryDate?: string | null;

  @ValidateIf(given)
  @Trim()
  @IsString()
  @MaxLength(100)
  officialReference?: string | null;

  @ValidateIf(given)
  @Trim()
  @IsString()
  @MaxLength(1000)
  notes?: string | null;

  /** The issued classes again (same set) with corrected source evidence. */
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => IssuanceClassDto)
  classes?: IssuanceClassDto[];
}

export class VoidIssuanceDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @Trim()
  @IsString()
  @Length(1, 500)
  reason!: string;
}

/**
 * "Mark licence issued & complete application". Settlement as for any
 * closure: nothing may stay owed (WAIVE_OUTSTANDING inline at most).
 */
export class CompleteApplicationDto extends FinancialSettlementDto {
  @ValidateIf(given)
  @Trim()
  @IsString()
  @MaxLength(500)
  notes?: string | null;

  /** The issuance shown to the user. */
  @IsOptional()
  @IsUUID()
  licenceIssuanceId?: string;

  /** Record the endorsement in the same step instead. */
  @IsOptional()
  @ValidateNested()
  @Type(() => RecordIssuanceDto)
  evidence?: RecordIssuanceDto;
}

const optionalDate = (value: string | null | undefined) =>
  value === undefined ? undefined : value === null ? null : calendarDate(value);

function toClasses(classes: IssuanceClassDto[]): IssuanceClassInput[] {
  return classes.map((c) => ({
    applicationVehicleClassId: c.applicationVehicleClassId,
    ...(c.learnerPermitEntitlementId !== undefined
      ? { learnerPermitEntitlementId: c.learnerPermitEntitlementId }
      : {}),
    ...(c.endorsedDate !== undefined
      ? { endorsedDate: optionalDate(c.endorsedDate) }
      : {}),
  }));
}

export function toRecordInput(dto: RecordIssuanceDto): RecordIssuanceInput {
  return {
    requestId: dto.requestId ?? null,
    confirmedEndorsedLearnerPermit: dto.confirmedEndorsedLearnerPermit,
    issuedDate: calendarDate(dto.issuedDate)!,
    expiryDate: optionalDate(dto.expiryDate) ?? null,
    officialReference: dto.officialReference ?? null,
    notes: dto.notes ?? null,
    classes: toClasses(dto.classes),
    fileId: dto.fileId ?? null,
  };
}

export function toCorrectInput(dto: CorrectIssuanceDto): CorrectIssuanceInput {
  return {
    expectedVersion: dto.expectedVersion,
    reason: dto.reason,
    ...(dto.issuedDate ? { issuedDate: calendarDate(dto.issuedDate)! } : {}),
    ...(dto.expiryDate !== undefined
      ? { expiryDate: optionalDate(dto.expiryDate) }
      : {}),
    ...(dto.officialReference !== undefined
      ? { officialReference: dto.officialReference }
      : {}),
    ...(dto.notes !== undefined ? { notes: dto.notes } : {}),
    ...(dto.classes ? { classes: toClasses(dto.classes) } : {}),
  };
}
