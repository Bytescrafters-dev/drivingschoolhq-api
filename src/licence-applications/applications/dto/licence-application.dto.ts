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
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { LicenceApplicationStatus } from '../../../generated/prisma/enums.js';
import { ISO_DATE_PATTERN } from '../../../common/time/calendar-date.js';
import { Trim } from '../../../common/validation/validation-pipe.js';
import type { ApplicationSort } from '../interfaces/licence-application.repository.js';

const DATE_MESSAGE = 'must be a calendar date (YYYY-MM-DD)';

/** Optional and nullable (null = unknown). */
const OptionalDate = () =>
  ValidateIf((_, value) => value !== undefined && value !== null);

export class ExistingLicenceClassDto {
  @IsString()
  @Length(1, 10)
  vehicleClassCode!: string;

  @OptionalDate()
  @Matches(ISO_DATE_PATTERN, { message: `firstObtainedAt ${DATE_MESSAGE}` })
  firstObtainedAt?: string | null;
}

/** Every field may be unknown: record what the applicant's licence shows. */
export class ExistingLicenceDto {
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(50)
  licenceNumber?: string | null;

  @OptionalDate()
  @Matches(ISO_DATE_PATTERN, { message: `currentCardIssuedAt ${DATE_MESSAGE}` })
  currentCardIssuedAt?: string | null;

  @OptionalDate()
  @Matches(ISO_DATE_PATTERN, { message: `expiresAt ${DATE_MESSAGE}` })
  expiresAt?: string | null;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => ExistingLicenceClassDto)
  classes?: ExistingLicenceClassDto[];
}

export class CreateLicenceApplicationDto {
  @IsUUID()
  customerId!: string;

  @IsUUID()
  applicationTypeId!: string;

  /** GET /tenant/licence-applications/options → id. */
  @IsUUID()
  expectedVersionId!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @Length(1, 10, { each: true })
  vehicleClassCodes!: string[];

  @IsOptional()
  @ValidateNested()
  @Type(() => ExistingLicenceDto)
  existingLicence?: ExistingLicenceDto | null;
}

export class UpdateLicenceApplicationDto {
  /** Omit to keep the classes; null is rejected. */
  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @Length(1, 10, { each: true })
  vehicleClassCodes?: string[];

  /** null removes the recorded existing licence. */
  @IsOptional()
  @ValidateNested()
  @Type(() => ExistingLicenceDto)
  existingLicence?: ExistingLicenceDto | null;
}

export class SetDmtApplicationDateDto {
  /** null clears the date. */
  @ValidateIf((_, value) => value !== null)
  @Matches(ISO_DATE_PATTERN, { message: `date ${DATE_MESSAGE}` })
  date!: string | null;
}

export class CloseLicenceApplicationDto {
  @Trim()
  @IsString()
  @Length(1, 500)
  reason!: string;
}

export class ListLicenceApplicationsQuery {
  @IsOptional()
  @IsIn([...Object.values(LicenceApplicationStatus), 'ALL'])
  status: LicenceApplicationStatus | 'ALL' = 'ALL';

  @IsOptional()
  @IsUUID()
  applicationTypeId?: string;

  @IsOptional()
  @IsString()
  @Length(1, 10)
  vehicleClassCode?: string;

  /** Application or customer number, applicant name, NIC/passport prefix. */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(100)
  search?: string;

  @IsOptional()
  @IsIn(['createdAt', 'applicationNumber', 'name'])
  sort: ApplicationSort = 'createdAt';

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
