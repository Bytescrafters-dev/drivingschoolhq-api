import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsObject,
  IsOptional,
  IsString,
  Length,
  MaxLength,
  ValidateNested,
} from 'class-validator';

export class WarningAcknowledgementDto {
  /** The warning codes shown to (and accepted by) the user. */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(60, { each: true })
  warnings!: string[];

  /** From the TRAINING_ACKNOWLEDGEMENT_REQUIRED response. */
  @IsString()
  @Length(64, 64)
  fingerprint!: string;
}

/** Any command that may need warnings acknowledged. */
export class AcknowledgeableDto {
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => WarningAcknowledgementDto)
  acknowledgement?: WarningAcknowledgementDto;
}
