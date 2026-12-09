import { IsIn, IsString, Length } from 'class-validator';
import { Trim } from '../../../common/validation/validation-pipe.js';

export class StageDeterminationDto {
  /** How the DMT confirmed the requirement for this application. */
  @IsIn(['REQUIRED', 'EXEMPT'])
  applicability!: 'REQUIRED' | 'EXEMPT';

  /** How it was confirmed (who, when, reference). Required. */
  @Trim()
  @IsString()
  @Length(1, 1000)
  notes!: string;
}
