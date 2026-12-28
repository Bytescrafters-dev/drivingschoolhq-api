import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDefined,
  IsEnum,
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
import {
  ApplicationColorLabel,
  FinancialClosureDisposition,
  LicenceApplicationStatus,
} from '../../../generated/prisma/enums.js';
import {
  AdvancePaymentDto,
  PackagePriceDto,
} from '../../finances/dto/application-finance.dto.js';
import { ISO_DATE_PATTERN } from '../../../common/time/calendar-date.js';
import { Trim } from '../../../common/validation/validation-pipe.js';
import type {
  ApplicationSort,
  ApplicationStatusFilter,
} from '../interfaces/licence-application.repository.js';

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
  /** A fresh UUID per form; resend the same one when retrying. */
  @IsUUID()
  requestId!: string;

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

  /** Required: the draft is saved only with its agreed price. */
  @IsDefined({ message: 'packagePrice is required' })
  @ValidateNested()
  @Type(() => PackagePriceDto)
  packagePrice!: PackagePriceDto;

  /** Money received now; omit when nothing was paid. */
  @IsOptional()
  @ValidateNested()
  @Type(() => AdvancePaymentDto)
  advancePayment?: AdvancePaymentDto | null;
}

/** Classes change through POST …/:id/class-amendments. */
export class UpdateLicenceApplicationDto {
  /** null removes the recorded existing licence. */
  @IsOptional()
  @ValidateNested()
  @Type(() => ExistingLicenceDto)
  existingLicence?: ExistingLicenceDto | null;
}

/** The DMT lodgement block: the lodged date and the barcode the DMT issued. */
export class SetDmtApplicationDateDto {
  /** null clears the date (refused while a barcode is recorded). */
  @ValidateIf((_, value) => value !== null)
  @Matches(ISO_DATE_PATTERN, { message: `date ${DATE_MESSAGE}` })
  date!: string | null;

  /**
   * Digits as printed (spaces ignored; e.g. "16616916"). Omitted keeps the
   * recorded barcode; null clears it. Needs a date.
   */
  @IsOptional()
  @IsString()
  @MaxLength(40)
  barcode?: string | null;
}

/**
 * How the closure settles the balance. Nothing may stay owed: collect first
 * (payments), refund credit first, or waive the whole outstanding amount
 * here (WAIVE_OUTSTANDING + financialReason + expectedFinancialSequence;
 * needs APPLICATION_BALANCE_WAIVE).
 */
export class FinancialSettlementDto {
  /** GET …/financial-summary → financialSequence (required to waive). */
  @IsOptional()
  @IsInt()
  @Min(0)
  expectedFinancialSequence?: number;

  @IsOptional()
  @IsIn([
    FinancialClosureDisposition.NONE,
    FinancialClosureDisposition.WAIVE_OUTSTANDING,
  ])
  financialDisposition?: FinancialClosureDisposition;

  /** Why the balance is waived (separate from the closure reason). */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(500)
  financialReason?: string;
}

export class CloseLicenceApplicationDto extends FinancialSettlementDto {
  @Trim()
  @IsString()
  @Length(1, 500)
  reason!: string;
}

export class HoldLicenceApplicationDto {
  @Trim()
  @IsString()
  @Length(1, 500)
  reason!: string;
}

/** One colour on or off: `{ color: "RED", selected: true }`. */
export class SetApplicationLabelDto {
  @IsEnum(ApplicationColorLabel)
  color!: ApplicationColorLabel;

  /** A JSON boolean ("true" strings are refused). */
  @IsBoolean()
  selected!: boolean;
}

/**
 * `?labels=RED,BLUE` or a repeated param → distinct, upper-cased values; an
 * empty value means no filter.
 */
export function parseLabelFilter(value: unknown): unknown {
  if (value === undefined || value === null) return undefined;
  const parts = (Array.isArray(value) ? value : [value]).flatMap((v) =>
    typeof v === 'string' ? v.split(',') : [v],
  );
  const labels = parts.map((v) =>
    typeof v === 'string' ? v.trim().toUpperCase() : v,
  );
  const present = labels.filter((v) => v !== '');
  return present.length === 0 ? undefined : [...new Set(present)];
}

export class ListLicenceApplicationsQuery {
  /** One status, OPEN (draft/active/on hold), CLOSED (final) or ALL. */
  @IsOptional()
  @IsIn([...Object.values(LicenceApplicationStatus), 'OPEN', 'CLOSED', 'ALL'])
  status: ApplicationStatusFilter = 'ALL';

  @IsOptional()
  @IsUUID()
  applicationTypeId?: string;

  @IsOptional()
  @IsString()
  @Length(1, 10)
  vehicleClassCode?: string;

  /** Applications with any of these colour labels. */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => parseLabelFilter(value))
  @IsArray()
  @ArrayMaxSize(5)
  @IsEnum(ApplicationColorLabel, { each: true })
  labels?: ApplicationColorLabel[];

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
