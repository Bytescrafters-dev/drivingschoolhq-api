import { AppError } from '../../../common/errors/app-error.js';
import type { TheorySessionStatus } from '../../../generated/prisma/enums.js';

/** A booked time span, half-open: [startsAt, endsAt). */
export interface Period {
  startsAt: Date;
  endsAt: Date;
}

/** Adjacent periods (one ends when the next starts) don't overlap. */
export function overlaps(a: Period, b: Period): boolean {
  return a.startsAt < b.endsAt && b.startsAt < a.endsAt;
}

/** Sessions that still occupy their trainer and participants. */
export const LIVE_SESSION_STATUSES: readonly TheorySessionStatus[] = [
  'SCHEDULED',
  'IN_PROGRESS',
];

/** A SCHEDULED session whose time has passed without being started. */
export function isOverdue(
  session: { status: TheorySessionStatus; scheduledEndAt: Date },
  now: Date,
): boolean {
  return session.status === 'SCHEDULED' && session.scheduledEndAt <= now;
}

export function assertSessionStatus(
  session: { status: TheorySessionStatus },
  allowed: TheorySessionStatus,
): void {
  if (session.status === allowed) return;
  const code =
    allowed === 'SCHEDULED'
      ? 'SESSION_NOT_SCHEDULED'
      : allowed === 'IN_PROGRESS'
        ? 'SESSION_NOT_IN_PROGRESS'
        : 'INVALID_SESSION_STATE';
  throw new AppError(
    'CONFLICT',
    code,
    `Not possible while the session is ${session.status}`,
    { status: session.status },
  );
}

export interface CapacityCheck {
  capacity: number | null;
  currentParticipants: number;
  resultingParticipants: number;
  /** True when the result goes over the (soft) capacity. */
  exceeded: boolean;
}

/**
 * Capacity is a soft target: going over it needs an explicit
 * acknowledgement for this request (409 SESSION_CAPACITY_EXCEEDED
 * otherwise), never a permanent bypass.
 */
export function checkCapacity(
  capacity: number | null,
  currentParticipants: number,
  adding: number,
  acknowledged: boolean,
): CapacityCheck {
  const resultingParticipants = currentParticipants + adding;
  const exceeded = capacity !== null && resultingParticipants > capacity;
  if (exceeded && !acknowledged) {
    throw new AppError(
      'CONFLICT',
      'SESSION_CAPACITY_EXCEEDED',
      `This session is full: it would have ${resultingParticipants} participants for a capacity of ${capacity}`,
      {
        capacity,
        currentParticipants,
        resultingParticipants,
        acknowledgementRequired: true,
      },
    );
  }
  return { capacity, currentParticipants, resultingParticipants, exceeded };
}

export function validateSchedule(period: Period, now: Date): void {
  if (period.startsAt >= period.endsAt) {
    throw new AppError(
      'BAD_REQUEST',
      'SESSION_TIMES_INVALID',
      'The session must end after it starts',
    );
  }
  if (period.startsAt <= now) {
    throw new AppError(
      'BAD_REQUEST',
      'SESSION_START_IN_PAST',
      'Sessions are scheduled in the future',
    );
  }
}

export function duplicateEnrolment(): AppError {
  return new AppError(
    'CONFLICT',
    'DUPLICATE_ENROLMENT',
    'This application is already booked into the session',
  );
}

/**
 * The time a live session occupies: its schedule, but a running session
 * keeps its people until it actually ends (it may overrun).
 */
export function occupiedPeriod(
  session: {
    status: TheorySessionStatus;
    scheduledStartAt: Date;
    scheduledEndAt: Date;
  },
  now: Date,
): Period {
  return {
    startsAt: session.scheduledStartAt,
    endsAt:
      session.status === 'IN_PROGRESS' && session.scheduledEndAt < now
        ? now
        : session.scheduledEndAt,
  };
}
