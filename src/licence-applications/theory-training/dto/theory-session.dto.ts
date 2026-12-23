import { Type } from 'class-transformer';
import {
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
} from 'class-validator';
import { Trim } from '../../../common/validation/validation-pipe.js';
import {
  PreferredLanguage,
  TheorySessionStatus,
} from '../../../generated/prisma/enums.js';
import { AcknowledgeableDto } from '../../training-schedule/dto/warning-acknowledgement.dto.js';
import type { SessionInput, SessionPatch } from '../theory-sessions.service.js';

const nullable = (_: unknown, value: unknown) =>
  value !== null && value !== undefined;

class SessionDetailsDto extends AcknowledgeableDto {
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(200)
  title?: string | null;

  /** Soft target; null/omitted = no limit. */
  @ValidateIf(nullable)
  @IsInt()
  @Min(1)
  @Max(1000)
  capacity?: number | null;

  @ValidateIf(nullable)
  @IsIn(Object.values(PreferredLanguage))
  language?: PreferredLanguage | null;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(200)
  location?: string | null;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(1000)
  notes?: string | null;
}

export class CreateTheorySessionDto extends SessionDetailsDto {
  /** ISO date-time (e.g. 2027-01-09T09:00:00+05:30). */
  @IsISO8601({ strict: true })
  scheduledStartAt!: string;

  @IsISO8601({ strict: true })
  scheduledEndAt!: string;

  @ValidateIf(nullable)
  @IsUUID()
  trainerTenantUserId?: string | null;
}

export class UpdateTheorySessionDto extends SessionDetailsDto {
  @IsOptional()
  @IsISO8601({ strict: true })
  scheduledStartAt?: string;

  @IsOptional()
  @IsISO8601({ strict: true })
  scheduledEndAt?: string;

  /** Confirms lowering the capacity below the current bookings. */
  @IsOptional()
  @IsBoolean()
  acknowledgeCapacityBelowEnrolment?: boolean;
}

export class AssignTrainerDto extends AcknowledgeableDto {
  /** null removes the trainer. */
  @ValidateIf((_, value) => value !== null)
  @IsUUID()
  trainerTenantUserId!: string | null;

  /** Required to replace or remove a trainer. */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(500)
  reason?: string | null;
}

export class CancelTheorySessionDto {
  @Trim()
  @IsString()
  @Length(1, 500)
  reason!: string;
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

export class ListTheorySessionsQuery extends PageQuery {
  @IsOptional()
  @IsISO8601({ strict: true })
  from?: string;

  @IsOptional()
  @IsISO8601({ strict: true })
  to?: string;

  @IsOptional()
  @IsIn(Object.values(TheorySessionStatus))
  status?: TheorySessionStatus;

  /** A trainer id or "unassigned". */
  @IsOptional()
  @ValidateIf((_, value) => value !== 'unassigned')
  @IsUUID()
  trainer?: string;

  @IsOptional()
  @IsIn(['true', 'false'])
  overdue?: 'true' | 'false';

  @IsOptional()
  @IsIn(['true', 'false'])
  overCapacity?: 'true' | 'false';
}

export class MyTheorySessionsQuery extends PageQuery {
  @IsOptional()
  @IsIn(['today', 'upcoming', 'ongoing', 'history', 'all'])
  scope: 'today' | 'upcoming' | 'ongoing' | 'history' | 'all' = 'upcoming';
}

export function toSessionInput(dto: CreateTheorySessionDto): SessionInput {
  return {
    ...dto,
    scheduledStartAt: new Date(dto.scheduledStartAt),
    scheduledEndAt: new Date(dto.scheduledEndAt),
  };
}

export function toSessionPatch(dto: UpdateTheorySessionDto): SessionPatch {
  return {
    ...dto,
    scheduledStartAt:
      dto.scheduledStartAt !== undefined
        ? new Date(dto.scheduledStartAt)
        : undefined,
    scheduledEndAt:
      dto.scheduledEndAt !== undefined
        ? new Date(dto.scheduledEndAt)
        : undefined,
  };
}
