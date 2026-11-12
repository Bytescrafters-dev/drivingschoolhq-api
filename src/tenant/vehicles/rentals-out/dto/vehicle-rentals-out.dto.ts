import {
  IsEnum,
  IsISO8601,
  IsOptional,
  IsString,
  Length,
  Matches,
  MaxLength,
} from 'class-validator';
import { LKR_AMOUNT_PATTERN } from '../../../../common/money/lkr.js';
import { Trim } from '../../../../common/validation/validation-pipe.js';
import { RentalRateType } from '../../../../generated/prisma/enums.js';
import { BookingEventDto } from '../../availability/dto/booking.dto.js';

const AMOUNT_MESSAGE =
  'must be a decimal string in LKR with at most 2 decimals, e.g. "12000.00"';

export class BookRentalOutDto {
  @Trim()
  @IsString()
  @Length(1, 120)
  renterName!: string;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(20)
  renterPhone?: string | null;

  /** NIC or company registration number. */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(50)
  renterReference?: string | null;

  /** ISO date-times; the end must be after the start and in the future. */
  @IsISO8601({ strict: true })
  startsAt!: string;

  @IsISO8601({ strict: true })
  endsAt!: string;

  @IsEnum(RentalRateType)
  rateType!: RentalRateType;

  /** LKR per unit of rateType; omitted (or 0) for FREE. */
  @IsOptional()
  @Matches(LKR_AMOUNT_PATTERN, { message: `rateAmount ${AMOUNT_MESSAGE}` })
  rateAmount?: string | null;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(1000)
  notes?: string | null;
}

/** Only the given fields change; once handed over the start is fixed. */
export class UpdateRentalOutDto {
  @IsOptional()
  @Trim()
  @IsString()
  @Length(1, 120)
  renterName?: string;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(20)
  renterPhone?: string | null;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(50)
  renterReference?: string | null;

  @IsOptional()
  @IsISO8601({ strict: true })
  startsAt?: string;

  @IsOptional()
  @IsISO8601({ strict: true })
  endsAt?: string;

  @IsOptional()
  @IsEnum(RentalRateType)
  rateType?: RentalRateType;

  @IsOptional()
  @Matches(LKR_AMOUNT_PATTERN, { message: `rateAmount ${AMOUNT_MESSAGE}` })
  rateAmount?: string;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(1000)
  notes?: string | null;
}

export class ReturnRentalOutDto extends BookingEventDto {
  /** Overrides the amount computed from the rate (LKR string). */
  @IsOptional()
  @Matches(LKR_AMOUNT_PATTERN, { message: `finalAmount ${AMOUNT_MESSAGE}` })
  finalAmount?: string;
}
