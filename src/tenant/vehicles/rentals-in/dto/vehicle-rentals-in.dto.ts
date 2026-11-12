import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { LKR_AMOUNT_PATTERN } from '../../../../common/money/lkr.js';
import { Trim } from '../../../../common/validation/validation-pipe.js';
import {
  RentalRateType,
  TransmissionType,
} from '../../../../generated/prisma/enums.js';
import { MAX_YEAR, MIN_YEAR, upper } from '../../dto/vehicles.dto.js';

const AMOUNT_MESSAGE =
  'must be a decimal string in LKR with at most 2 decimals, e.g. "12000.00"';

/** The rented vehicle; an existing outside vehicle is matched by registration. */
export class RentedVehicleDto {
  /** Without the province, e.g. NB-1234. */
  @IsString()
  @Length(1, 20)
  registrationNumber!: string;

  @Transform(upper)
  @IsString()
  @Length(1, 10)
  vehicleClass!: string;

  @Trim()
  @IsString()
  @Length(1, 60)
  make!: string;

  @Trim()
  @IsString()
  @Length(1, 60)
  model!: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(MIN_YEAR)
  @Max(MAX_YEAR)
  year?: number | null;

  @IsOptional()
  @IsEnum(TransmissionType)
  transmission?: TransmissionType | null;

  @IsOptional()
  @IsBoolean()
  hasDualControls?: boolean;
}

class RentalInTermsDto {
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(100)
  providerContact?: string | null;

  @IsOptional()
  @Matches(LKR_AMOUNT_PATTERN, { message: `rateAmount ${AMOUNT_MESSAGE}` })
  rateAmount?: string | null;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(1000)
  notes?: string | null;
}

export class BookRentalInDto extends RentalInTermsDto {
  @ValidateNested()
  @Type(() => RentedVehicleDto)
  vehicle!: RentedVehicleDto;

  /** Who the vehicle is rented from. */
  @Trim()
  @IsString()
  @Length(1, 120)
  provider!: string;

  /** ISO date-times; the end must be after the start and in the future. */
  @IsISO8601({ strict: true })
  startsAt!: string;

  @IsISO8601({ strict: true })
  endsAt!: string;

  @IsEnum(RentalRateType)
  rateType!: RentalRateType;
}

/** Only the given fields change; once handed over the start is fixed. */
export class UpdateRentalInDto extends RentalInTermsDto {
  @IsOptional()
  @Trim()
  @IsString()
  @Length(1, 120)
  provider?: string;

  @IsOptional()
  @IsISO8601({ strict: true })
  startsAt?: string;

  @IsOptional()
  @IsISO8601({ strict: true })
  endsAt?: string;

  @IsOptional()
  @IsEnum(RentalRateType)
  rateType?: RentalRateType;
}
