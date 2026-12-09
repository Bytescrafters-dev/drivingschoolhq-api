import { IsOptional, IsString, MaxLength } from 'class-validator';
import { SCAN_CODE_MAX_LENGTH } from '../domain/scan-code.js';

/** Exactly one of the two (checked by the service). */
export class ScanStudentIdDto {
  /** The QR payload as read from the card. */
  @IsOptional()
  @IsString()
  @MaxLength(SCAN_CODE_MAX_LENGTH)
  code?: string;

  /** Manual fallback: the number printed on the card. */
  @IsOptional()
  @IsString()
  @MaxLength(20)
  applicationNumber?: string;
}
