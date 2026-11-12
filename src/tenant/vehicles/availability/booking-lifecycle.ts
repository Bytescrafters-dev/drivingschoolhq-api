import { AppError } from '../../../common/errors/app-error.js';
import { VehicleBookingStatus } from '../../../generated/prisma/enums.js';
import { assertNotInFuture } from '../odometer-rules.js';
import type { BookingTimes, Period } from './booking-period.js';

/**
 * Lifecycle rules shared by every booking type (loans, rentals in and out):
 *
 *   SCHEDULED ──handover──▶ ACTIVE ──return──▶ COMPLETED
 *       └──cancel──▶ CANCELLED     (ACTIVE bookings are returned, not cancelled)
 *
 * Closed bookings (COMPLETED/CANCELLED) are history and never change.
 */

/** A planned period: ends after it starts, and not already over. */
export function assertPlannedPeriod(period: Period, now: Date): void {
  if (period.endsAt.getTime() <= period.startsAt.getTime()) {
    throw new AppError(
      'BAD_REQUEST',
      'INVALID_BOOKING_PERIOD',
      'The end must be after the start',
    );
  }
  if (period.endsAt.getTime() <= now.getTime()) {
    throw new AppError(
      'BAD_REQUEST',
      'BOOKING_IN_PAST',
      'The booking must end in the future',
    );
  }
}

/** When a handover/return happened: given (not in the future) or now. */
export function eventTime(at: string | undefined, now: Date): Date {
  const time = at ? new Date(at) : now;
  assertNotInFuture(
    time,
    now,
    'BOOKING_TIME_IN_FUTURE',
    'A handover or return cannot be dated in the future',
  );
  return time;
}

function closed(): AppError {
  return new AppError(
    'CONFLICT',
    'BOOKING_CLOSED',
    'This booking is completed or cancelled and can no longer change',
  );
}

function alreadyHandedOver(message: string): AppError {
  return new AppError('CONFLICT', 'BOOKING_ALREADY_HANDED_OVER', message);
}

function isClosed(status: VehicleBookingStatus): boolean {
  return (
    status === VehicleBookingStatus.COMPLETED ||
    status === VehicleBookingStatus.CANCELLED
  );
}

/** Edits: open bookings only; the start is fixed once handed over. */
export function assertEditable(
  booking: BookingTimes,
  change: { startsAt?: Date },
): void {
  if (isClosed(booking.status)) throw closed();
  if (
    booking.status === VehicleBookingStatus.ACTIVE &&
    change.startsAt &&
    change.startsAt.getTime() !== booking.startsAt.getTime()
  ) {
    throw alreadyHandedOver(
      'The vehicle has been handed over; only the end can change',
    );
  }
}

/** Handover: SCHEDULED only, and before the planned end. */
export function assertCanHandOver(booking: BookingTimes, at: Date): void {
  if (isClosed(booking.status)) throw closed();
  if (booking.status === VehicleBookingStatus.ACTIVE) {
    throw alreadyHandedOver('The vehicle has already been handed over');
  }
  if (at.getTime() >= booking.endsAt.getTime()) {
    throw new AppError(
      'CONFLICT',
      'BOOKING_PERIOD_ENDED',
      'The booking period has ended; move the end date before the handover',
    );
  }
}

/** Return: ACTIVE only, not before the handover. */
export function assertCanReturn(booking: BookingTimes, at: Date): void {
  if (isClosed(booking.status)) throw closed();
  if (booking.status === VehicleBookingStatus.SCHEDULED) {
    throw new AppError(
      'CONFLICT',
      'BOOKING_NOT_HANDED_OVER',
      'The vehicle has not been handed over yet; cancel the booking instead',
    );
  }
  if (at.getTime() < booking.handedOverAt!.getTime()) {
    throw new AppError(
      'BAD_REQUEST',
      'RETURN_BEFORE_HANDOVER',
      'The return cannot be before the handover',
    );
  }
}

/** Cancel: SCHEDULED only. */
export function assertCancellable(booking: BookingTimes): void {
  if (isClosed(booking.status)) throw closed();
  if (booking.status === VehicleBookingStatus.ACTIVE) {
    throw alreadyHandedOver(
      'The vehicle has been handed over; record its return instead',
    );
  }
}

/** Trimmed text, or null when blank. */
export function blankToNull(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}
