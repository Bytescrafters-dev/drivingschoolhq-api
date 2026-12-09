import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { Trim } from '../../../common/validation/validation-pipe.js';

export class AcknowledgementItemDto {
  @IsUUID()
  ruleId!: string;

  /** "application" or "class:<vehicleClassId>" from GET …/eligibility. */
  @IsString()
  @Matches(/^(application|class:[0-9a-f-]{36})$/)
  scopeKey!: string;

  /** The fingerprint shown with the result (proves what was reviewed). */
  @IsString()
  @Matches(/^[0-9a-f]{64}$/)
  fingerprint!: string;
}

export class AcknowledgeGuidelinesDto {
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => AcknowledgementItemDto)
  items!: AcknowledgementItemDto[];

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(1000)
  notes?: string | null;
}
