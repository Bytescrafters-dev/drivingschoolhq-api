import { Type } from 'class-transformer';
import { IsEnum, IsInt, IsString, Length, Max, Min } from 'class-validator';
import { StoredFilePurpose } from '../../generated/prisma/enums.js';

export class CreateUploadDto {
  @IsEnum(StoredFilePurpose)
  purpose!: StoredFilePurpose;

  /** e.g. image/jpeg; must be allowed for the purpose. */
  @IsString()
  @Length(1, 100)
  contentType!: string;

  /** Exact size in bytes; the upload only accepts this size. */
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100 * 1024 * 1024)
  sizeBytes!: number;

  @IsString()
  @Length(1, 255)
  fileName!: string;
}
