import { Type } from 'class-transformer';
import {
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
  PracticalAssignmentStatus,
  PracticalSessionStatus,
} from '../../../generated/prisma/enums.js';
import { AcknowledgeableDto } from '../../training-schedule/dto/warning-acknowledgement.dto.js';

const nullable = (_: unknown, value: unknown) =>
  value !== null && value !== undefined;

/** Omitted is fine; null is not. */
const present = (_: unknown, value: unknown) => value !== undefined;

class SessionDetailsDto extends AcknowledgeableDto {
  /** Soft target; null/omitted = no limit. */
  @ValidateIf(nullable)
  @IsInt()
  @Min(1)
  @Max(1000)
  capacity?: number | null;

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

export class CreatePracticalSessionDto extends SessionDetailsDto {
  @IsString()
  @Length(1, 10)
  vehicleClassCode!: string;

  /** ISO date-time (e.g. 2027-01-09T09:00:00+05:30). */
  @IsISO8601({ strict: true })
  scheduledStartAt!: string;

  @IsISO8601({ strict: true })
  scheduledEndAt!: string;

  /** Both can be assigned later. */
  @ValidateIf(nullable)
  @IsUUID()
  vehicleId?: string | null;

  @ValidateIf(nullable)
  @IsUUID()
  instructorProfileId?: string | null;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(500)
  instructorNote?: string | null;
}

export class UpdatePracticalSessionDto extends SessionDetailsDto {
  /** The revision being edited; refused when the session moved on. */
  @ValidateIf(present)
  @IsInt()
  @Min(1)
  expectedRevision?: number;

  @ValidateIf(present)
  @IsString()
  @Length(1, 10)
  vehicleClassCode?: string;

  @ValidateIf(present)
  @IsISO8601({ strict: true })
  scheduledStartAt?: string;

  @ValidateIf(present)
  @IsISO8601({ strict: true })
  scheduledEndAt?: string;
}

class ResourceChangeDto extends AcknowledgeableDto {
  /** Required when something was assigned before. */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(500)
  reason?: string | null;

  @ValidateIf(present)
  @IsInt()
  @Min(1)
  expectedRevision?: number;
}

export class SetVehicleDto extends ResourceChangeDto {
  /** null removes the vehicle. */
  @ValidateIf((_, value) => value !== null)
  @IsUUID()
  vehicleId!: string | null;
}

export class SetInstructorDto extends ResourceChangeDto {
  /** null removes the instructor; the same one is offered the session again. */
  @ValidateIf((_, value) => value !== null)
  @IsUUID()
  instructorProfileId!: string | null;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(500)
  note?: string | null;
}

export class AcceptSessionDto extends AcknowledgeableDto {
  /** The session revision the instructor is looking at. */
  @IsInt()
  @Min(1)
  revision!: number;
}

export class TurnDownSessionDto {
  @IsInt()
  @Min(1)
  revision!: number;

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
  @Max(50)
  pageSize: number = 20;
}

export class ListPracticalSessionsQuery extends PageQuery {
  @IsOptional()
  @IsISO8601({ strict: true })
  from?: string;

  @IsOptional()
  @IsISO8601({ strict: true })
  to?: string;

  @IsOptional()
  @IsIn(Object.values(PracticalSessionStatus))
  status?: PracticalSessionStatus;

  @IsOptional()
  @IsString()
  @Length(1, 10)
  vehicleClassCode?: string;

  @IsOptional()
  @IsUUID()
  vehicleId?: string;

  @IsOptional()
  @IsUUID()
  instructorProfileId?: string;

  @IsOptional()
  @IsIn([...Object.values(PracticalAssignmentStatus), 'UNASSIGNED'])
  assignment?: PracticalAssignmentStatus | 'UNASSIGNED';

  @IsOptional()
  @IsIn(['true', 'false'])
  overdue?: 'true' | 'false';

  /** Accepted, with a vehicle in service, not started yet. */
  @IsOptional()
  @IsIn(['true'])
  bookable?: 'true';
}

export class MyPracticalSessionsQuery extends PageQuery {
  @IsOptional()
  @IsIn(['today', 'awaiting', 'upcoming', 'ongoing', 'history', 'all'])
  scope: 'today' | 'awaiting' | 'upcoming' | 'ongoing' | 'history' | 'all' =
    'upcoming';
}

/** Vehicles or instructors for a class and time. */
export class EligibleResourcesQuery {
  @IsString()
  @Length(1, 10)
  vehicleClassCode!: string;

  @IsISO8601({ strict: true })
  startAt!: string;

  @IsISO8601({ strict: true })
  endAt!: string;

  /** The session being edited (it doesn't clash with itself). */
  @IsOptional()
  @IsUUID()
  sessionId?: string;
}
