import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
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
  ValidateNested,
} from 'class-validator';
import { LKR_AMOUNT_PATTERN } from '../../../common/money/lkr.js';
import { ISO_DATE_PATTERN } from '../../../common/time/calendar-date.js';
import { Trim } from '../../../common/validation/validation-pipe.js';
import {
  PracticalTestAttemptStatus,
  PracticalTestResult,
  PracticalTestReviewReason,
  PracticalTestVehicleSource,
} from '../../../generated/prisma/enums.js';
import { WarningAcknowledgementDto } from '../../training-schedule/dto/warning-acknowledgement.dto.js';
import { SCAN_CODE_MAX_LENGTH } from '../../student-id/domain/scan-code.js';
import { calendarDate } from '../../written-tests/dto/written-test.dto.js';
import type {
  CorrectionInput,
  DetailsInput,
  ResultInput,
  VehicleInput,
} from '../practical-tests.service.js';

const DATE = { message: 'must be a calendar date (YYYY-MM-DD)' };
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
/** Present and not null (null clears an optional detail). */
const given = (_: unknown, value: unknown) =>
  value !== null && value !== undefined;

/** Optional appointment details; null clears one, omitted keeps it. */
export class DetailsDto {
  @ValidateIf(given)
  @Matches(TIME_PATTERN, { message: 'reportingTime must be HH:mm' })
  reportingTime?: string | null;

  @ValidateIf(given)
  @Trim()
  @IsString()
  @MaxLength(200)
  location?: string | null;

  /** The DMT examiner's name as told to the school (free text). */
  @ValidateIf(given)
  @Trim()
  @IsString()
  @MaxLength(120)
  examinerName?: string | null;

  @ValidateIf(given)
  @Trim()
  @IsString()
  @MaxLength(100)
  examReference?: string | null;

  @ValidateIf(given)
  @Trim()
  @IsString()
  @MaxLength(500)
  notes?: string | null;
}

export class VehicleDto {
  @IsIn(Object.values(PracticalTestVehicleSource))
  source!: PracticalTestVehicleSource;

  /** SCHOOL_MANAGED only: the school's vehicle (registration taken from it). */
  @ValidateIf((o: VehicleDto) => o.source === 'SCHOOL_MANAGED')
  @IsUUID()
  vehicleId?: string;

  /** EXTERNAL / CUSTOMER_OWNED only. */
  @ValidateIf(
    (o: VehicleDto) => o.source === 'EXTERNAL' || o.source === 'CUSTOMER_OWNED',
  )
  @Trim()
  @IsString()
  @Length(2, 20)
  @Matches(/^[A-Za-z0-9 -]+$/, {
    message:
      'registrationNumber may contain letters, digits, spaces and hyphens',
  })
  registrationNumber?: string;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(300)
  notes?: string;
}

export class ScheduleClassDto extends DetailsDto {
  @IsUUID()
  applicationVehicleClassId!: string;

  @Matches(ISO_DATE_PATTERN, DATE)
  scheduledDate!: string;

  /** Optional preselection (no reservation). */
  @IsOptional()
  @ValidateNested()
  @Type(() => VehicleDto)
  vehicle?: VehicleDto;
}

class AcknowledgeableDto {
  @IsOptional()
  @ValidateNested()
  @Type(() => WarningAcknowledgementDto)
  acknowledgement?: WarningAcknowledgementDto;
}

export class SchedulePracticalTestsDto extends AcknowledgeableDto {
  @IsUUID()
  requestId!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => ScheduleClassDto)
  classes!: ScheduleClassDto[];
}

export class ReschedulePracticalTestDto extends DetailsDto {
  @IsUUID()
  requestId!: string;

  @Trim()
  @IsString()
  @Length(1, 500)
  reason!: string;

  @Matches(ISO_DATE_PATTERN, DATE)
  scheduledDate!: string;

  /** A new preselection, or null to drop it; omitted: carried over. */
  @ValidateIf((_: unknown, v: unknown) => v !== null && v !== undefined)
  @ValidateNested()
  @Type(() => VehicleDto)
  vehicle?: VehicleDto | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => WarningAcknowledgementDto)
  acknowledgement?: WarningAcknowledgementDto;
}

export class ReasonDto {
  @Trim()
  @IsString()
  @Length(1, 500)
  reason!: string;
}

export class UpdateDetailsDto extends DetailsDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion?: number;
}

export class UpdateDetailsManyDto extends DetailsDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(100)
  @IsUUID('all', { each: true })
  attemptIds!: string[];
}

export class SelectVehicleDto {
  @ValidateNested()
  @Type(() => VehicleDto)
  vehicle!: VehicleDto;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion?: number;
}

export class CheckInDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10)
  @IsUUID('all', { each: true })
  attemptIds!: string[];
}

export class AbsentDto {
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(500)
  notes?: string;
}

export class ConductedDto {
  @Matches(ISO_DATE_PATTERN, DATE)
  actualTestDate!: string;
}

export class FeeDto {
  /** Exact LKR amount, e.g. "1500" or "1500.00". */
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

export class RecordResultDto {
  @IsIn(Object.values(PracticalTestResult))
  result!: PracticalTestResult;

  /** The attempt's version as shown (a stale view is refused). */
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  /** Required unless the test was already marked conducted with its date. */
  @IsOptional()
  @Matches(ISO_DATE_PATTERN, DATE)
  actualTestDate?: string;

  /** Required from SCHEDULED: the class was actually examined. */
  @IsOptional()
  @IsBoolean()
  confirmExaminationConducted?: boolean;

  @IsOptional()
  @ValidateNested()
  @Type(() => VehicleDto)
  vehicle?: VehicleDto;

  @IsOptional()
  @IsBoolean()
  keepSelectedVehicle?: boolean;

  @ValidateIf(given)
  @Trim()
  @IsString()
  @MaxLength(120)
  examinerName?: string | null;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(100)
  resultReference?: string;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(500)
  resultNotes?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => FeeDto)
  reExaminationFee?: FeeDto;
}

export class CorrectPracticalTestDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @Trim()
  @IsString()
  @Length(1, 500)
  reason!: string;

  @IsIn(['COMPLETED', 'ABSENT', 'NOT_CONDUCTED'])
  status!: 'COMPLETED' | 'ABSENT' | 'NOT_CONDUCTED';

  @ValidateIf((o: CorrectPracticalTestDto) => o.status === 'COMPLETED')
  @IsIn(Object.values(PracticalTestResult))
  result?: PracticalTestResult;

  @IsOptional()
  @Matches(ISO_DATE_PATTERN, DATE)
  actualTestDate?: string;

  @ValidateIf((o: CorrectPracticalTestDto) => o.status === 'NOT_CONDUCTED')
  @Trim()
  @IsString()
  @Length(1, 500)
  notConductedReason?: string;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(500)
  absenceNotes?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => VehicleDto)
  vehicle?: VehicleDto;

  @ValidateIf(given)
  @Trim()
  @IsString()
  @MaxLength(120)
  examinerName?: string | null;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(100)
  resultReference?: string;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(500)
  resultNotes?: string;
}

export class RaiseReviewDto {
  @IsIn(Object.values(PracticalTestReviewReason))
  reason!: PracticalTestReviewReason;

  @Trim()
  @IsString()
  @Length(1, 500)
  notes!: string;
}

export class ResolveReviewDto {
  @Trim()
  @IsString()
  @Length(1, 500)
  notes!: string;
}

/** Exactly one of code / applicationNumber (checked by the service). */
export class LookupDto {
  @IsOptional()
  @IsString()
  @MaxLength(SCAN_CODE_MAX_LENGTH)
  code?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  applicationNumber?: string;

  /** The trial date (default: today in Sri Lanka). */
  @IsOptional()
  @Matches(ISO_DATE_PATTERN, DATE)
  date?: string;
}

export class DateQuery {
  @IsOptional()
  @Matches(ISO_DATE_PATTERN, DATE)
  date?: string;
}

export class RequiredDateQuery {
  @Matches(ISO_DATE_PATTERN, DATE)
  date!: string;
}

class PageQuery {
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

export class HistoryQuery extends PageQuery {}

export class TrialDayQuery extends PageQuery {
  /** One day (default: today in Sri Lanka)… */
  @IsOptional()
  @Matches(ISO_DATE_PATTERN, DATE)
  date?: string;

  /** …or a range of at most 31 days. */
  @IsOptional()
  @Matches(ISO_DATE_PATTERN, DATE)
  from?: string;

  @IsOptional()
  @Matches(ISO_DATE_PATTERN, DATE)
  to?: string;

  /** Default: everything but cancellations. */
  @IsOptional()
  @IsIn(['ALL', ...Object.values(PracticalTestAttemptStatus)])
  status?: PracticalTestAttemptStatus | 'ALL';

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(10)
  vehicleClassCode?: string;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(100)
  location?: string;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(100)
  search?: string;
}

export class FollowUpQuery extends PageQuery {
  @IsIn(['OVERDUE', 'AWAITING_RESULT', 'NOT_SCHEDULED'])
  mode!: 'OVERDUE' | 'AWAITING_RESULT' | 'NOT_SCHEDULED';
}

export { calendarDate };

export function toDetails(dto: DetailsDto): DetailsInput {
  return {
    reportingTime: dto.reportingTime,
    location: dto.location,
    examinerName: dto.examinerName,
    examReference: dto.examReference,
    notes: dto.notes,
  };
}

export function toVehicle(dto: VehicleDto): VehicleInput {
  return {
    source: dto.source,
    vehicleId: dto.vehicleId ?? null,
    registrationNumber: dto.registrationNumber ?? null,
    notes: dto.notes ?? null,
  };
}

export function toResultInput(dto: RecordResultDto): ResultInput {
  return {
    result: dto.result,
    expectedVersion: dto.expectedVersion,
    actualTestDate: calendarDate(dto.actualTestDate) ?? null,
    confirmExaminationConducted: dto.confirmExaminationConducted,
    vehicle: dto.vehicle ? toVehicle(dto.vehicle) : null,
    keepSelectedVehicle: dto.keepSelectedVehicle,
    examinerName: dto.examinerName,
    resultReference: dto.resultReference,
    resultNotes: dto.resultNotes,
    reExaminationFee: dto.reExaminationFee ?? null,
  };
}

export function toCorrectionInput(
  dto: CorrectPracticalTestDto,
): CorrectionInput {
  return {
    ...dto,
    actualTestDate: calendarDate(dto.actualTestDate) ?? null,
    vehicle: dto.vehicle ? toVehicle(dto.vehicle) : null,
  };
}
