import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDate,
  IsEnum,
  IsIn,
  IsInt,
  IsObject,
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
import {
  ApplicationStageType,
  EligibilityEvaluationPoint,
  EligibilityRuleType,
  LicenceApplicationTypeStatus,
  StageApplicability,
} from '../../../generated/prisma/enums.js';
import { Trim } from '../../../common/validation/validation-pipe.js';

/**
 * Optional, but never null: an omitted field is left unchanged, while an
 * explicit null on a non-nullable field is a 400 (not a database error).
 */
const NotNullable = () => ValidateIf((_, value) => value !== undefined);

const CODE_PATTERN = /^[A-Za-z][A-Za-z0-9_]{1,49}$/;
const CODE_MESSAGE =
  'code must be 2-50 characters: a letter, then letters, digits or underscores';

export class ListApplicationTypesQuery {
  @IsOptional()
  @IsEnum(LicenceApplicationTypeStatus)
  status?: LicenceApplicationTypeStatus;
}

export class ListDocumentTypesQuery {
  /** "true" = active only, "false" = inactive only, omitted = all. */
  @IsOptional()
  @IsIn(['true', 'false'])
  active?: 'true' | 'false';
}

export class CreateCatalogEntryDto {
  @Trim()
  @IsString()
  @Matches(CODE_PATTERN, { message: CODE_MESSAGE })
  code!: string;

  @Trim()
  @IsString()
  @Length(1, 100)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10_000)
  sortOrder?: number;
}

/** The code is immutable. */
export class UpdateCatalogEntryDto {
  @NotNullable()
  @Trim()
  @IsString()
  @Length(1, 100)
  name?: string;

  /** null clears it. */
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string | null;

  @NotNullable()
  @IsInt()
  @Min(0)
  @Max(10_000)
  sortOrder?: number;
}

export class CreateVersionDto {
  /** Copy the configuration of this version (same type); omitted = empty. */
  @IsOptional()
  @IsUUID()
  cloneFromVersionId?: string;
}

export class UpdateVersionDto {
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  instructions?: string | null;

  @NotNullable()
  @IsBoolean()
  collectsExistingLicence?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  changeSummary?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  regulatorySource?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(5000)
  verificationNotes?: string | null;
}

export class SetVehicleClassesDto {
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @Length(1, 10, { each: true })
  vehicleClassCodes!: string[];
}

export class DocumentRequirementDto {
  @IsString()
  @Matches(CODE_PATTERN, { message: CODE_MESSAGE })
  documentTypeCode!: string;

  @IsBoolean()
  isRequired!: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  label?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  instructions?: string | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10_000)
  sortOrder?: number;
}

export class SetDocumentRequirementsDto {
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => DocumentRequirementDto)
  requirements!: DocumentRequirementDto[];
}

export class StageRequirementDto {
  @IsEnum(ApplicationStageType)
  stageType!: ApplicationStageType;

  @IsEnum(StageApplicability)
  applicability!: StageApplicability;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  instructions?: string | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10_000)
  sortOrder?: number;
}

export class SetStageRequirementsDto {
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => StageRequirementDto)
  stages!: StageRequirementDto[];
}

export class EligibilityRuleDto {
  @IsString()
  @Matches(CODE_PATTERN, { message: CODE_MESSAGE })
  code!: string;

  @Trim()
  @IsString()
  @Length(1, 200)
  title!: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string | null;

  @IsEnum(EligibilityRuleType)
  ruleType!: EligibilityRuleType;

  /** Typed per rule type; validated by the server (see GET metadata). */
  @IsObject()
  parameters!: Record<string, unknown>;

  @IsEnum(EligibilityEvaluationPoint)
  evaluationPoint!: EligibilityEvaluationPoint;

  @IsBoolean()
  requiresAcknowledgement!: boolean;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(10_000)
  sortOrder?: number;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  regulatoryReference?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  verificationNote?: string | null;

  /** Empty or omitted = the rule applies to every requested class. */
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @Length(1, 10, { each: true })
  vehicleClassCodes?: string[];
}

export class SetEligibilityRulesDto {
  @IsArray()
  @ArrayMaxSize(100)
  @ValidateNested({ each: true })
  @Type(() => EligibilityRuleDto)
  rules!: EligibilityRuleDto[];
}

export class PublishVersionDto {
  /** ISO date-time; omitted = now. Never in the past. */
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  effectiveFrom?: Date;

  @Trim()
  @IsString()
  @Length(1, 2000)
  changeSummary!: string;

  /**
   * Required (true) when the version or any rule still has verification
   * notes: the admin publishes knowing those points are unconfirmed.
   */
  @IsOptional()
  @IsBoolean()
  acknowledgeVerificationNotes?: boolean;
}
