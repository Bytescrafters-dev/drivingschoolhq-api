import { AppError } from '../../../common/errors/app-error.js';
import { normalizeLkrAmount } from '../../../common/money/lkr.js';
import { RentalRateType } from '../../../generated/prisma/enums.js';
import type { Period } from './booking-period.js';

const MS_PER_HOUR = 3_600_000;
const MS_PER_DAY = 24 * MS_PER_HOUR;
/** NUMERIC(12,2): at most 9,999,999,999.99. */
const MAX_CENTS = 999_999_999_999;

/**
 * The rate as stored: FREE is always 0; every other rate needs an amount.
 * Returns the canonical 2-decimal LKR string.
 */
export function parseRate(
  rateType: RentalRateType,
  rateAmount: string | null | undefined,
): string {
  if (rateType === RentalRateType.FREE) {
    if (rateAmount != null && toCents(normalizeLkrAmount(rateAmount)) !== 0) {
      throw new AppError(
        'BAD_REQUEST',
        'INVALID_RATE',
        'A free rental has no rate amount',
      );
    }
    return '0.00';
  }
  if (rateAmount == null) {
    throw new AppError(
      'BAD_REQUEST',
      'RATE_AMOUNT_REQUIRED',
      'Enter the rate amount for this rate type',
    );
  }
  return normalizeLkrAmount(rateAmount);
}

/**
 * How many rate units a period/distance is charged:
 * - FLAT: 1;
 * - PER_HOUR / PER_DAY: started hours / 24-hour days, at least 1;
 * - PER_KM: the distance (null until it is known);
 * - FREE: 0.
 */
export function chargeUnits(
  rateType: RentalRateType,
  period: Period,
  distanceKm: number | null,
): number | null {
  const ms = Math.max(0, period.endsAt.getTime() - period.startsAt.getTime());
  switch (rateType) {
    case RentalRateType.FREE:
      return 0;
    case RentalRateType.FLAT:
      return 1;
    case RentalRateType.PER_HOUR:
      return Math.max(1, Math.ceil(ms / MS_PER_HOUR));
    case RentalRateType.PER_DAY:
      return Math.max(1, Math.ceil(ms / MS_PER_DAY));
    case RentalRateType.PER_KM:
      return distanceKm;
  }
}

/**
 * Rate × units as a 2-decimal LKR string (exact integer-cent arithmetic);
 * null when it can't be known yet (PER_KM before the return).
 */
export function rentalCharge(
  rateType: RentalRateType,
  rateAmount: string,
  period: Period,
  distanceKm: number | null,
): string | null {
  const units = chargeUnits(rateType, period, distanceKm);
  if (units === null) return null;
  const cents = toCents(rateAmount) * units;
  if (cents > MAX_CENTS) {
    throw new AppError(
      'BAD_REQUEST',
      'RENTAL_AMOUNT_TOO_LARGE',
      'The rental amount is too large',
    );
  }
  return fromCents(cents);
}

/** "12000.50" → 1200050 (input is a canonical LKR string). */
function toCents(amount: string): number {
  const [integer, fraction = '00'] = amount.split('.');
  return Number(integer) * 100 + Number(fraction.padEnd(2, '0'));
}

function fromCents(cents: number): string {
  const integer = Math.floor(cents / 100);
  return `${integer}.${String(cents % 100).padStart(2, '0')}`;
}

/** What the rate gives for the actual handover→return period and distance. */
export function actualCharge(rental: {
  rateType: RentalRateType;
  rateAmount: string;
  handedOverAt: Date | null;
  returnedAt: Date | null;
  handoverOdometerKm: number | null;
  returnOdometerKm: number | null;
}): string | null {
  if (!rental.handedOverAt || !rental.returnedAt) return null;
  const distanceKm =
    rental.handoverOdometerKm !== null && rental.returnOdometerKm !== null
      ? rental.returnOdometerKm - rental.handoverOdometerKm
      : null;
  return rentalCharge(
    rental.rateType,
    rental.rateAmount,
    { startsAt: rental.handedOverAt, endsAt: rental.returnedAt },
    distanceKm,
  );
}

/**
 * The charge for a return: computed from the actual period/distance. With
 * a staff override the computation is informational only, so an amount too
 * large to store (e.g. from a mistyped odometer) gives null instead of
 * blocking the return.
 */
export function returnCharge(
  rental: Parameters<typeof actualCharge>[0],
  override: string | null,
): { computed: string | null; finalAmount: string } {
  if (override === null) {
    const computed = actualCharge(rental)!;
    return { computed, finalAmount: computed };
  }
  return { computed: displayCharge(rental), finalAmount: override };
}

/** actualCharge for display: null when it can't be stored. */
export function displayCharge(
  rental: Parameters<typeof actualCharge>[0],
): string | null {
  try {
    return actualCharge(rental);
  } catch (error) {
    if (error instanceof AppError && error.code === 'RENTAL_AMOUNT_TOO_LARGE') {
      return null;
    }
    throw error;
  }
}
