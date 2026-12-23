import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { Trim } from '../../../common/validation/validation-pipe.js';
import { PracticalTrainingOutcome } from '../../../generated/prisma/enums.js';
import { SCAN_CODE_MAX_LENGTH } from '../../student-id/domain/scan-code.js';
import { AcknowledgeableDto } from '../../training-schedule/dto/warning-acknowledgement.dto.js';

/** Fits the odometer column. */
const MAX_ODOMETER_KM = 9_999_999;

export class ReasonDto {
  @Trim()
  @IsString()
  @Length(1, 500)
  reason!: string;
}

export class EnrolPracticalParticipantDto extends AcknowledgeableDto {
  @IsUUID()
  requestId!: string;

  /** The requested class is the session's own. */
  @IsUUID()
  applicationId!: string;
}

export class EnrolPracticalParticipantsDto extends AcknowledgeableDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @IsUUID('all', { each: true })
  applicationIds!: string[];
}

export class ScheduleClassDto extends AcknowledgeableDto {
  @IsUUID()
  requestId!: string;

  @IsUUID()
  sessionId!: string;
}

export class ReschedulePracticalParticipantDto extends AcknowledgeableDto {
  @Trim()
  @IsString()
  @Length(1, 500)
  reason!: string;

  @IsUUID()
  targetSessionId!: string;
}

export class PracticalWalkInDto extends AcknowledgeableDto {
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
}

/** A reading, or the reason there is none (exactly one). */
export class StartPracticalSessionDto extends AcknowledgeableDto {
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsInt()
  @Min(0)
  @Max(MAX_ODOMETER_KM)
  odometerKm?: number | null;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(500)
  odometerException?: string | null;
}

export class NoDrivingReasonDto extends ReasonDto {
  @IsUUID()
  participantId!: string;
}

export class CompletePracticalSessionDto extends StartPracticalSessionDto {
  /** Marks every booking still without attendance ABSENT (explicit). */
  @IsOptional()
  @IsBoolean()
  markRemainingAbsent?: boolean;

  /** One per person who came but never drove. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => NoDrivingReasonDto)
  noDrivingReasons?: NoDrivingReasonDto[];

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(1000)
  notes?: string | null;
}

export class PracticalScanDto {
  /** The Student Training ID QR text as read (or its identifier). */
  @IsString()
  @MaxLength(SCAN_CODE_MAX_LENGTH)
  code!: string;

  /** Also record a booked applicant present. */
  @IsOptional()
  @IsBoolean()
  checkIn?: boolean;
}

export class RecordPracticalAttendanceDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(200)
  @IsUUID('all', { each: true })
  participantIds!: string[];

  @IsIn(['ATTENDED', 'ABSENT'])
  status!: 'ATTENDED' | 'ABSENT';

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(500)
  absenceNotes?: string | null;
}

export class CorrectPracticalAttendanceDto extends ReasonDto {
  @IsIn(['ATTENDED', 'ABSENT'])
  status!: 'ATTENDED' | 'ABSENT';
}

export class StartTurnDto {
  @IsUUID()
  requestId!: string;

  @IsOptional()
  @IsBoolean()
  markAttended?: boolean;

  /** Only when no learner permit is needed: how the licence was checked. */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(500)
  existingLicenceNote?: string | null;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(1000)
  notes?: string | null;
}

export class EndTurnDto {
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(1000)
  notes?: string | null;
}

export class CorrectTurnDto extends ReasonDto {
  @IsISO8601({ strict: true })
  startedAt!: string;

  @IsISO8601({ strict: true })
  endedAt!: string;
}

export class RecordPracticalOutcomeDto {
  @IsIn(Object.values(PracticalTrainingOutcome))
  outcome!: PracticalTrainingOutcome;

  /** Required for both outcomes. */
  @Trim()
  @IsString()
  @Length(1, 1000)
  feedback!: string;
}

export class CorrectPracticalOutcomeDto extends RecordPracticalOutcomeDto {
  @Trim()
  @IsString()
  @Length(1, 500)
  reason!: string;
}

export class PracticalPageQuery {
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

export class PracticalApplicationsQuery extends PracticalPageQuery {
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(100)
  search?: string;
}
