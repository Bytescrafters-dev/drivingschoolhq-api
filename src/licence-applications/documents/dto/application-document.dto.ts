import {
  IsBoolean,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  MaxLength,
  ValidateIf,
} from 'class-validator';
import { Trim } from '../../../common/validation/validation-pipe.js';

/**
 * { collected: true, notes? } marks the document collected;
 * { collected: false, reason } unmarks it (reason required).
 */
export class SetDocumentCollectionDto {
  @IsBoolean()
  collected!: boolean;

  @ValidateIf((o: SetDocumentCollectionDto) => o.collected === true)
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(500)
  notes?: string | null;

  @ValidateIf((o: SetDocumentCollectionDto) => o.collected === false)
  @Trim()
  @IsString()
  @Length(1, 500)
  reason?: string;
}

/** The upload (POST /tenant/uploads, purpose APPLICATION_DOCUMENT) to attach. */
export class AttachDocumentFileDto {
  @IsUUID()
  fileId!: string;
}

export class AddExtraDocumentDto {
  @Trim()
  @IsString()
  @Length(1, 200)
  label!: string;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(2000)
  instructions?: string | null;
}

export class RemoveExtraDocumentDto {
  @Trim()
  @IsString()
  @Length(1, 500)
  reason!: string;
}
