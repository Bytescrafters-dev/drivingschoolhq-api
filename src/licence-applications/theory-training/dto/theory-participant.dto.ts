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
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Trim } from '../../../common/validation/validation-pipe.js';
import { TheoryTrainingOutcome } from '../../../generated/prisma/enums.js';
import { SCAN_CODE_MAX_LENGTH } from '../../student-id/domain/scan-code.js';

export class EnrolParticipantDto {
  @IsUUID()
  requestId!: string;

  @IsUUID()
  applicationId!: string;

  /** Confirms booking beyond the session's (soft) capacity. */
  @IsOptional()
  @IsBoolean()
  acknowledgeCapacityExceeded?: boolean;
}

export class EnrolParticipantsDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @IsUUID('all', { each: true })
  applicationIds!: string[];

  @IsOptional()
  @IsBoolean()
  acknowledgeCapacityExceeded?: boolean;
}

export class ScheduleApplicationDto {
  @IsUUID()
  requestId!: string;

  @IsUUID()
  sessionId!: string;

  @IsOptional()
  @IsBoolean()
  acknowledgeCapacityExceeded?: boolean;
}

export class ReasonDto {
  @Trim()
  @IsString()
  @Length(1, 500)
  reason!: string;
}

export class RescheduleParticipantDto extends ReasonDto {
  @IsUUID()
  targetSessionId!: string;

  @IsOptional()
  @IsBoolean()
  acknowledgeCapacityExceeded?: boolean;
}

export class CompleteSessionDto {
  /** Marks every booking still without attendance ABSENT (explicit). */
  @IsOptional()
  @IsBoolean()
  markRemainingAbsent?: boolean;
}

export class ScanAttendanceDto {
  /** The Student Training ID QR text as read (or its identifier). */
  @IsString()
  @MaxLength(SCAN_CODE_MAX_LENGTH)
  code!: string;
}

export class WalkInDto {
  @IsUUID()
  requestId!: string;

  /** The application, or its scanned code. */
  @IsOptional()
  @IsUUID()
  applicationId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(SCAN_CODE_MAX_LENGTH)
  code?: string;

  @IsOptional()
  @IsBoolean()
  markAttended?: boolean;

  @IsOptional()
  @IsBoolean()
  acknowledgeCapacityExceeded?: boolean;
}

export class RecordAttendanceDto {
  @IsIn(['ATTENDED', 'ABSENT'])
  status!: 'ATTENDED' | 'ABSENT';

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(500)
  absenceNotes?: string | null;
}

export class BulkAttendanceDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @IsUUID('all', { each: true })
  participantIds!: string[];

  @IsIn(['ATTENDED', 'ABSENT'])
  status!: 'ATTENDED' | 'ABSENT';
}

export class RecordOutcomeDto {
  @IsIn(Object.values(TheoryTrainingOutcome))
  outcome!: TheoryTrainingOutcome;

  /** Required for both outcomes. */
  @Trim()
  @IsString()
  @Length(1, 1000)
  feedback!: string;
}

export class CorrectAttendanceDto extends ReasonDto {
  @IsIn(['ATTENDED', 'ABSENT'])
  status!: 'ATTENDED' | 'ABSENT';
}

export class CorrectOutcomeDto extends RecordOutcomeDto {
  @Trim()
  @IsString()
  @Length(1, 500)
  reason!: string;
}

export class EligibleApplicationsQuery {
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(100)
  search?: string;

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

export class TheoryHistoryQuery {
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
