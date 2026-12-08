import { AppError } from '../../../common/errors/app-error.js';
import { normalizeLkrAmount } from '../../../common/money/lkr.js';

/**
 * LKR amounts as integer cents. NUMERIC(12,2) tops out below 10^12 cents, well
 * inside Number.MAX_SAFE_INTEGER, so integer arithmetic stays exact. Values
 * cross the API and the database as decimal strings ("25000.00"), never as
 * floats.
 */
export type Cents = number;

/** "25000", "25000.5", "25000.50" → 2500050. Rejects anything else. */
export function parseLkr(amount: string): Cents {
  const [integer, fraction] = normalizeLkrAmount(amount).split('.');
  return Number(integer) * 100 + Number(fraction);
}

/** A strictly positive amount (payments, refunds…). */
export function parsePositiveLkr(amount: string): Cents {
  const cents = parseLkr(amount);
  if (cents <= 0) {
    throw new AppError(
      'BAD_REQUEST',
      'INVALID_PAYMENT_AMOUNT',
      'The amount must be greater than zero',
    );
  }
  return cents;
}

/** 2500050 → "25000.50". */
export function formatLkr(cents: Cents): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

/** From a stored NUMERIC(12,2) (Prisma Decimal → toFixed(2)). */
export function centsOf(stored: { toFixed(digits: number): string }): Cents {
  return parseLkr(stored.toFixed(2));
}
