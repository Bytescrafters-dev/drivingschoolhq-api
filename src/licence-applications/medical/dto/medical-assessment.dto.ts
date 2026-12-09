import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  MaxLength,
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
  MedicalOutcome,
  MedicalRestrictionType,
} from '../../../generated/prisma/enums.js';
import type {
  AppointmentInput,
  AppointmentPatch,
  ResultInput,
} from '../medical-assessments.service.js';

const DATE_MESSAGE = 'must be a calendar date (YYYY-MM-DD)';
const nullable = (_: unknown, value: unknown) =>
  value !== null && value !== undefined;

class AppointmentDetailsDto {
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(100)
  appointmentReference?: string | null;

  /** Who assesses (the frontend suggests "NTMI"); as entered, not verified. */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(200)
  provider?: string | null;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(200)
  location?: string | null;

  /** Operational notes only (no diagnoses or clinical details). */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(500)
  notes?: string | null;
}

export class ScheduleMedicalAssessmentDto extends AppointmentDetailsDto {
  @IsUUID()
  requestId!: string;

  /** Appointment date and time (ISO date-time). */
  @IsISO8601({ strict: true })
  scheduledAt!: string;
}

export class UpdateMedicalAppointmentDto extends AppointmentDetailsDto {
  /** A new time; it can't be cleared (null is refused by the service). */
  @ValidateIf(nullable)
  @IsISO8601({ strict: true })
  scheduledAt?: string | null;
}

export class MedicalClassResultDto {
  @IsUUID()
  applicationVehicleClassId!: string;

  @IsIn(Object.values(MedicalOutcome))
  outcome!: MedicalOutcome;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(500)
  notes?: string | null;
}

export class MedicalRestrictionDto {
  /** Omitted / null: applies to this assessment's covered classes generally. */
  @ValidateIf(nullable)
  @IsUUID()
  applicationVehicleClassId?: string | null;

  @IsIn(Object.values(MedicalRestrictionType))
  restrictionType!: MedicalRestrictionType;

  /** As stated by the authority; required for OTHER. */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(1000)
  instructions?: string | null;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(200)
  authorityReference?: string | null;
}

export class MedicalDocumentCollectionDto {
  /** Must be true: marks the checklist's medical certificate collected. */
  @IsIn([true])
  markCollected!: true;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(500)
  notes?: string | null;
}

export class RecordMedicalResultDto {
  @Matches(ISO_DATE_PATTERN, { message: `assessmentDate ${DATE_MESSAGE}` })
  assessmentDate!: string;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(200)
  provider?: string | null;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(200)
  location?: string | null;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(100)
  certificateNumber?: string | null;

  @ValidateIf(nullable)
  @Matches(ISO_DATE_PATTERN, {
    message: `certificateIssuedDate ${DATE_MESSAGE}`,
  })
  certificateIssuedDate?: string | null;

  /** Only an expiry printed by the authority (never a computed one). */
  @ValidateIf(nullable)
  @Matches(ISO_DATE_PATTERN, {
    message: `certificateExpiryDate ${DATE_MESSAGE}`,
  })
  certificateExpiryDate?: string | null;

  /** Classes the assessment actually covered, each with its outcome. */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => MedicalClassResultDto)
  classResults!: MedicalClassResultDto[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => MedicalRestrictionDto)
  restrictions?: MedicalRestrictionDto[];

  /** "Fit with restrictions" reported, the details still to come. */
  @IsOptional()
  @IsBoolean()
  restrictionDetailsPending?: boolean;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(500)
  notes?: string | null;

  /** Explicitly mark the checklist's medical certificate collected too. */
  @IsOptional()
  @ValidateNested()
  @Type(() => MedicalDocumentCollectionDto)
  documentCollection?: MedicalDocumentCollectionDto;

  /** An APPLICATION_DOCUMENT upload: the certificate's copy (optional). */
  @IsOptional()
  @IsUUID()
  certificateFileId?: string;
}

export class RecordCompletedMedicalAssessmentDto extends RecordMedicalResultDto {
  @IsUUID()
  requestId!: string;
}

export class CorrectMedicalResultDto extends RecordMedicalResultDto {
  @IsUUID()
  requestId!: string;

  @Trim()
  @IsString()
  @Length(1, 500)
  reason!: string;
}

export class CancelMedicalAssessmentDto {
  @Trim()
  @IsString()
  @Length(1, 500)
  reason!: string;
}

export function toAppointmentInput(
  dto: ScheduleMedicalAssessmentDto,
): AppointmentInput {
  return { ...details(dto), scheduledAt: new Date(dto.scheduledAt) };
}

export function toAppointmentPatch(
  dto: UpdateMedicalAppointmentDto,
): AppointmentPatch {
  return {
    ...details(dto),
    ...(dto.scheduledAt !== undefined
      ? {
          scheduledAt:
            dto.scheduledAt === null ? null : new Date(dto.scheduledAt),
        }
      : {}),
  };
}

export function toResultInput(dto: RecordMedicalResultDto): ResultInput {
  return {
    assessmentDate: calendarDate(dto.assessmentDate)!,
    provider: dto.provider,
    location: dto.location,
    certificateNumber: dto.certificateNumber,
    certificateIssuedDate: calendarDate(dto.certificateIssuedDate),
    certificateExpiryDate: calendarDate(dto.certificateExpiryDate),
    classResults: dto.classResults,
    restrictions: dto.restrictions,
    restrictionDetailsPending: dto.restrictionDetailsPending,
    notes: dto.notes,
    documentCollection: dto.documentCollection
      ? { notes: dto.documentCollection.notes }
      : null,
    certificateFileId: dto.certificateFileId ?? null,
  };
}

function details(dto: AppointmentDetailsDto) {
  const out: Partial<AppointmentInput> = {};
  for (const key of [
    'appointmentReference',
    'provider',
    'location',
    'notes',
  ] as const) {
    if (dto[key] !== undefined) out[key] = dto[key];
  }
  return out;
}

function calendarDate(value: string | null | undefined): Date | null {
  if (value === null || value === undefined) return null;
  try {
    return parseIsoDate(value);
  } catch {
    throw new AppError('BAD_REQUEST', 'INVALID_DATE', `Invalid date: ${value}`);
  }
}
