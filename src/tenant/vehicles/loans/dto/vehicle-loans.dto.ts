import {
  IsIn,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';
import { Trim } from '../../../../common/validation/validation-pipe.js';
import { BookingPageQuery } from '../../availability/dto/booking.dto.js';

export class BookLoanDto {
  /** The borrowing branch (any ACTIVE branch of the school). */
  @IsUUID()
  branchId!: string;

  /** ISO date-times; the end must be after the start and in the future. */
  @IsISO8601({ strict: true })
  startsAt!: string;

  @IsISO8601({ strict: true })
  endsAt!: string;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(1000)
  notes?: string | null;
}

/** Only the given fields change; once handed over the start is fixed. */
export class UpdateLoanDto {
  @IsOptional()
  @IsISO8601({ strict: true })
  startsAt?: string;

  @IsOptional()
  @IsISO8601({ strict: true })
  endsAt?: string;

  @IsOptional()
  @Trim()
  @IsString()
  @MaxLength(1000)
  notes?: string | null;
}

export class ListLoansQuery extends BookingPageQuery {
  /** OUT: lent by the working branch; IN: borrowed by it. */
  @IsOptional()
  @IsIn(['IN', 'OUT'])
  direction?: 'IN' | 'OUT';
}
