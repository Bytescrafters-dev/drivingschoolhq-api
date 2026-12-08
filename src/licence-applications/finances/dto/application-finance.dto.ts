import {
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  MaxLength,
  Min,
} from 'class-validator';
import { LKR_AMOUNT_PATTERN } from '../../../common/money/lkr.js';
import { Trim } from '../../../common/validation/validation-pipe.js';
import { ApplicationPaymentMethod } from '../../../generated/prisma/enums.js';
import type { PriceRevisionReason } from '../application-finances.service.js';

const AMOUNT_MESSAGE =
  'must be an LKR amount as a string, at most 2 decimals (e.g. "25000.00")';

export const Amount = () =>
  Matches(LKR_AMOUNT_PATTERN, { message: `$property ${AMOUNT_MESSAGE}` });

/** The agreed package total (LKR, decimal string; "0" needs notes). */
export class PackagePriceDto {
  @IsString()
  @Amount()
  amount!: string;

  /** What the package includes, discounts agreed… */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(1000)
  notes?: string | null;
}

export class AdvancePaymentDto {
  @IsString()
  @Amount()
  amount!: string;

  @IsIn(Object.values(ApplicationPaymentMethod))
  method!: ApplicationPaymentMethod;

  /** When the money was received (ISO date-time); defaults to now. */
  @IsOptional()
  @IsISO8601({ strict: true })
  receivedAt?: string;

  /** Bank / cheque / slip reference. Never card numbers. */
  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(100)
  referenceNumber?: string | null;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(1000)
  notes?: string | null;
}

export class RecordPaymentDto extends AdvancePaymentDto {
  /** A fresh UUID per payment; resend the same one when retrying. */
  @IsUUID()
  requestId!: string;
}

export class RecordRefundDto {
  @IsUUID()
  requestId!: string;

  @IsString()
  @Amount()
  amount!: string;

  @IsIn(Object.values(ApplicationPaymentMethod))
  method!: ApplicationPaymentMethod;

  /** When the money was returned (ISO date-time); defaults to now. */
  @IsOptional()
  @IsISO8601({ strict: true })
  refundedAt?: string;

  @Trim()
  @IsString()
  @Length(1, 500)
  reason!: string;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(100)
  referenceNumber?: string | null;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(1000)
  notes?: string | null;
}

export class ReverseLedgerEntryDto {
  @IsUUID()
  requestId!: string;

  @Trim()
  @IsString()
  @Length(1, 500)
  reason!: string;
}

export class RevisePackagePriceDto {
  /** GET …/financial-summary → financialSequence. */
  @IsInt()
  @Min(0)
  expectedFinancialSequence!: number;

  @IsString()
  @Amount()
  amount!: string;

  @IsIn(['DISCOUNT', 'CORRECTION', 'OTHER'])
  reasonCode!: PriceRevisionReason;

  /** Why the price changed (required). */
  @Trim()
  @IsString()
  @Length(1, 1000)
  notes!: string;
}
