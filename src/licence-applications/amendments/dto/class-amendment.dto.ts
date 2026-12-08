import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  Equals,
  IsArray,
  IsDefined,
  IsInt,
  IsOptional,
  IsString,
  Length,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { Trim } from '../../../common/validation/validation-pipe.js';
import { Amount } from '../../finances/dto/application-finance.dto.js';

export class AmendmentPriceDto {
  /** The new agreed TOTAL (not the difference). */
  @ValidateIf((o: AmendmentPriceDto) => o.unchanged === undefined)
  @IsString()
  @Amount()
  newAmount?: string;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(1000)
  notes?: string | null;

  /** true confirms the agreed price stays as it is. */
  @IsOptional()
  @Equals(true)
  unchanged?: true;
}

export class ClassAmendmentDto {
  /** GET …/financial-summary → financialSequence. */
  @IsInt()
  @Min(0)
  expectedFinancialSequence!: number;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @Length(1, 10, { each: true })
  add?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @Length(1, 10, { each: true })
  withdraw?: string[];

  @Trim()
  @IsString()
  @Length(1, 500)
  reason!: string;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(1000)
  customerRequestNotes?: string | null;

  @IsDefined({ message: 'price is required: a new total or unchanged: true' })
  @ValidateNested()
  @Type(() => AmendmentPriceDto)
  price!: AmendmentPriceDto;
}
