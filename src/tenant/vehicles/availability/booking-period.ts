import { VehicleBookingStatus } from '../../../generated/prisma/enums.js';

/** The kinds of booking that take a vehicle for a period. */
export type BookingKind = 'INTERNAL_LOAN' | 'RENTAL_IN' | 'RENTAL_OUT';

/** The time facts every booking type shares. */
export interface BookingTimes {
  status: VehicleBookingStatus;
  startsAt: Date;
  endsAt: Date;
  handedOverAt: Date | null;
}

export interface Period {
  startsAt: Date;
  endsAt: Date;
}

/** An open booking as seen by the availability rules. */
export interface OpenBooking extends BookingTimes {
  id: string;
  kind: BookingKind;
  /** The branch using the vehicle (loans, rental-in); null for rental-out. */
  branchId: string | null;
}

export const OPEN_BOOKING_STATUSES: VehicleBookingStatus[] = [
  VehicleBookingStatus.SCHEDULED,
  VehicleBookingStatus.ACTIVE,
];

export function isOpen(booking: { status: VehicleBookingStatus }): boolean {
  return OPEN_BOOKING_STATUSES.includes(booking.status);
}

/**
 * The period a booking occupies. ACTIVE bookings start at the earlier of the
 * planned start and the handover, and run at least until now (an overdue
 * vehicle is still out).
 */
export function occupiedPeriod(booking: BookingTimes, now: Date): Period {
  if (booking.status !== VehicleBookingStatus.ACTIVE) {
    return { startsAt: booking.startsAt, endsAt: booking.endsAt };
  }
  const handedOver = booking.handedOverAt ?? booking.startsAt;
  return {
    startsAt: new Date(
      Math.min(booking.startsAt.getTime(), handedOver.getTime()),
    ),
    endsAt: new Date(Math.max(booking.endsAt.getTime(), now.getTime())),
  };
}

/** Half-open periods [start, end): back-to-back bookings don't clash. */
export function overlaps(a: Period, b: Period): boolean {
  return (
    a.startsAt.getTime() < b.endsAt.getTime() &&
    b.startsAt.getTime() < a.endsAt.getTime()
  );
}

/** The first open booking (other than `excludeId`) that clashes with `period`. */
export function findConflict<T extends OpenBooking>(
  period: Period,
  open: T[],
  now: Date,
  excludeId?: string,
): T | null {
  return (
    open.find(
      (b) =>
        b.id !== excludeId &&
        isOpen(b) &&
        overlaps(period, occupiedPeriod(b, now)),
    ) ?? null
  );
}

/** Informational flags; nothing is blocked by them. */
export interface BookingFlags {
  /** ACTIVE past its planned end. */
  overdue: boolean;
  /** SCHEDULED past its planned start without a handover. */
  handoverLate: boolean;
}

export function bookingFlags(booking: BookingTimes, now: Date): BookingFlags {
  const t = now.getTime();
  return {
    overdue:
      booking.status === VehicleBookingStatus.ACTIVE &&
      t > booking.endsAt.getTime(),
    handoverLate:
      booking.status === VehicleBookingStatus.SCHEDULED &&
      t > booking.startsAt.getTime(),
  };
}

/** Who has the vehicle right now (derived from bookings, never stored). */
export type VehicleHolder<T extends OpenBooking = OpenBooking> =
  | { kind: 'HOME' }
  /** Another branch has it (internal loan or rental-in). */
  | { kind: 'BRANCH'; branchId: string; booking: T }
  /** Outside the school (rental-out): no branch can use it. */
  | { kind: 'RENTED_OUT'; booking: T };

export function currentHolder<T extends OpenBooking>(
  open: T[],
): VehicleHolder<T> {
  const active = open.find((b) => b.status === VehicleBookingStatus.ACTIVE);
  if (!active) return { kind: 'HOME' };
  if (active.kind === 'RENTAL_OUT')
    return { kind: 'RENTED_OUT', booking: active };
  return { kind: 'BRANCH', branchId: active.branchId!, booking: active };
}

/** The earliest SCHEDULED booking, if any. */
export function nextScheduled<T extends OpenBooking>(open: T[]): T | null {
  return (
    open
      .filter((b) => b.status === VehicleBookingStatus.SCHEDULED)
      .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime())[0] ?? null
  );
}

/** The branch that may put the vehicle to work now (null: rented out). */
export function holdingBranchId(
  homeBranchId: string | null,
  holder: VehicleHolder,
): string | null {
  if (holder.kind === 'RENTED_OUT') return null;
  if (holder.kind === 'BRANCH') return holder.branchId;
  return homeBranchId;
}

/**
 * Whether `branchId` has the vehicle for the whole period: at home with
 * nothing taking it away, or on back-to-back loans/rentals to the branch
 * that cover the period without a gap.
 */
export function heldThroughout(
  homeBranchId: string | null,
  open: readonly OpenBooking[],
  branchId: string,
  period: Period,
  now: Date,
): boolean {
  const away = open
    .filter((b) => isOpen(b) && overlaps(period, occupiedPeriod(b, now)))
    .sort(
      (a, b) =>
        occupiedPeriod(a, now).startsAt.getTime() -
        occupiedPeriod(b, now).startsAt.getTime(),
    );
  if (homeBranchId === branchId) return away.length === 0;
  let coveredUntil = period.startsAt.getTime();
  for (const booking of away) {
    const { startsAt, endsAt } = occupiedPeriod(booking, now);
    if (booking.branchId !== branchId) return false;
    if (startsAt.getTime() > coveredUntil) return false;
    coveredUntil = Math.max(coveredUntil, endsAt.getTime());
  }
  return coveredUntil >= period.endsAt.getTime();
}

/** A practical training session that reserves or is using a vehicle. */
export interface TrainingUse {
  sessionId: string;
  vehicleId: string;
  branchId: string;
  live: boolean;
  scheduledStartAt: Date;
  scheduledEndAt: Date;
  actualStartAt: Date | null;
}

/** A running session keeps the vehicle until it ends (it may overrun). */
export function trainingPeriod(use: TrainingUse, now: Date): Period {
  if (!use.live) {
    return { startsAt: use.scheduledStartAt, endsAt: use.scheduledEndAt };
  }
  const started = use.actualStartAt ?? use.scheduledStartAt;
  return {
    startsAt: new Date(
      Math.min(started.getTime(), use.scheduledStartAt.getTime()),
    ),
    endsAt: new Date(Math.max(use.scheduledEndAt.getTime(), now.getTime() + 1)),
  };
}
