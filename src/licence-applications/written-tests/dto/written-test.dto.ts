import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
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
import { AppError } from '../../../common/errors/app-error.js';
import {
  ISO_DATE_PATTERN,
  parseIsoDate,
} from '../../../common/time/calendar-date.js';
import { Trim } from '../../../common/validation/validation-pipe.js';
import {
  PreferredLanguage,
  WrittenTestMethod,
  WrittenTestResult,
} from '../../../generated/prisma/enums.js';
import { LKR_AMOUNT_PATTERN } from '../../../common/money/lkr.js';
import type {
  AppointmentInput,
  CorrectionInput,
  HistoricalInput,
  ResultInput,
} from '../written-tests.service.js';

const DATE = { message: 'must be a calendar date (YYYY-MM-DD)' };
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
const nullable = (_: unknown, value: unknown) =>
  value !== null && value !== undefined;

class AppointmentDto {
  @IsOptional()
  @Matches(TIME_PATTERN, { message: 'scheduledTime must be HH:mm' })
  scheduledTime?: string;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(200)
  location?: string;

  @IsOptional()
  @IsIn(Object.values(PreferredLanguage))
  language?: PreferredLanguage;

  @IsOptional()
  @IsIn(Object.values(WrittenTestMethod))
  method?: WrittenTestMethod;

  /** Official appointment/exam reference, if supplied. */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(100)
  examReference?: string;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(500)
  notes?: string;
}

class ReviewDto extends AppointmentDto {
  /** Keys of the warnings reviewed (from the readiness response). */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @IsString({ each: true })
  @MaxLength(100, { each: true })
  acknowledgedWarningCodes?: string[];

  @IsOptional()
  @IsString()
  @Length(64, 64)
  expectedReadinessFingerprint?: string;
}

export class ScheduleWrittenTestDto extends ReviewDto {
  @IsUUID()
  requestId!: string;

  @Matches(ISO_DATE_PATTERN, DATE)
  scheduledDate!: string;
}

export class RescheduleWrittenTestDto extends ScheduleWrittenTestDto {
  @Trim()
  @IsString()
  @Length(1, 500)
  reason!: string;
}

/** Moving the date/time needs a fresh readiness review (like scheduling). */
export class CorrectAppointmentDto extends ReviewDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @Trim()
  @IsString()
  @Length(1, 500)
  reason!: string;

  @IsOptional()
  @Matches(ISO_DATE_PATTERN, DATE)
  scheduledDate?: string;
}

export class CancelWrittenTestDto {
  @Trim()
  @IsString()
  @Length(1, 500)
  reason!: string;
}

export class RecordAttendanceDto {
  @IsIn(['ATTENDED', 'ABSENT'])
  status!: 'ATTENDED' | 'ABSENT';

  @ValidateIf((o: RecordAttendanceDto) => o.status === 'ATTENDED')
  @Matches(ISO_DATE_PATTERN, DATE)
  actualExamDate?: string;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(500)
  notes?: string;
}

export class FeeDto {
  /** Exact LKR amount, e.g. "500" or "500.00". */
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

export class ReopenTheoryDto {
  @Trim()
  @IsString()
  @Length(1, 500)
  reason!: string;
}

class ScoreDto {
  @ValidateIf(nullable)
  @IsInt()
  @Min(0)
  @Max(10_000)
  score?: number | null;

  @ValidateIf(nullable)
  @IsInt()
  @Min(1)
  @Max(10_000)
  maximumScore?: number | null;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(100)
  resultReference?: string;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(500)
  notes?: string;
}

export class RecordResultDto extends ScoreDto {
  @IsIn(Object.values(WrittenTestResult))
  result!: WrittenTestResult;

  /** Required unless attendance was already recorded with its date. */
  @IsOptional()
  @Matches(ISO_DATE_PATTERN, DATE)
  actualExamDate?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => ReopenTheoryDto)
  reopenTheoryTraining?: ReopenTheoryDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => FeeDto)
  reExaminationFee?: FeeDto;
}

export class CorrectResultDto extends ScoreDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @Trim()
  @IsString()
  @Length(1, 500)
  reason!: string;

  @IsIn(['COMPLETED', 'ABSENT'])
  status!: 'COMPLETED' | 'ABSENT';

  @ValidateIf((o: CorrectResultDto) => o.status === 'COMPLETED')
  @IsIn(Object.values(WrittenTestResult))
  result?: WrittenTestResult;

  @IsOptional()
  @Matches(ISO_DATE_PATTERN, DATE)
  actualExamDate?: string;
}

export class HistoricalRecordDto extends ScoreDto {
  @IsUUID()
  requestId!: string;

  @Trim()
  @IsString()
  @Length(1, 500)
  reason!: string;

  @IsIn(['COMPLETED', 'ABSENT'])
  status!: 'COMPLETED' | 'ABSENT';

  @ValidateIf((o: HistoricalRecordDto) => o.status === 'COMPLETED')
  @IsIn(Object.values(WrittenTestResult))
  result?: WrittenTestResult;

  /** The exam date (for an absence: the appointment date). */
  @Matches(ISO_DATE_PATTERN, DATE)
  actualExamDate!: string;

  @IsOptional()
  @Matches(ISO_DATE_PATTERN, DATE)
  scheduledDate?: string;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(200)
  location?: string;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(100)
  examReference?: string;
}

export class ReadinessQuery {
  @Matches(ISO_DATE_PATTERN, DATE)
  date!: string;
}

export class WrittenTestQueueQuery {
  @IsOptional()
  @IsIn([
    'ALL',
    'NEEDS_CONFIRMATION',
    'PASSED',
    'AWAITING',
    'UPCOMING',
    'FOLLOW_UP',
    'NOT_SCHEDULED',
  ])
  queue:
    | 'ALL'
    | 'NEEDS_CONFIRMATION'
    | 'PASSED'
    | 'AWAITING'
    | 'UPCOMING'
    | 'FOLLOW_UP'
    | 'NOT_SCHEDULED' = 'ALL';

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(100)
  search?: string;

  /** Filter on the row's appointment date (rows without a date drop out). */
  @IsOptional()
  @Matches(ISO_DATE_PATTERN, DATE)
  from?: string;

  @IsOptional()
  @Matches(ISO_DATE_PATTERN, DATE)
  to?: string;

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

export class HistoryQuery {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  pageSize: number = 20;
}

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

export function toAppointmentInput(
  dto: ScheduleWrittenTestDto,
): AppointmentInput {
  return {
    scheduledDate: calendarDate(dto.scheduledDate),
    scheduledTime: dto.scheduledTime ?? null,
    location: dto.location,
    language: dto.language,
    method: dto.method,
    examReference: dto.examReference,
    notes: dto.notes,
  };
}

export function toResultInput(dto: RecordResultDto): ResultInput {
  return {
    actualExamDate: calendarDate(dto.actualExamDate) ?? null,
    result: dto.result,
    score: dto.score ?? null,
    maximumScore: dto.maximumScore ?? null,
    resultReference: dto.resultReference,
    notes: dto.notes,
    reopenTheoryTraining: dto.reopenTheoryTraining ?? null,
    reExaminationFee: dto.reExaminationFee ?? null,
  };
}

export function toCorrectionInput(dto: CorrectResultDto): CorrectionInput {
  return {
    ...dto,
    actualExamDate: calendarDate(dto.actualExamDate) ?? null,
  };
}

export function toHistoricalInput(dto: HistoricalRecordDto): HistoricalInput {
  return {
    ...dto,
    actualExamDate: calendarDate(dto.actualExamDate),
    scheduledDate: calendarDate(dto.scheduledDate) ?? null,
  };
}
