import { AppError } from '../../../common/errors/app-error.js';

/** The lifecycle theory and practical sessions share. */
export type TrainingSessionStatus =
  'SCHEDULED' | 'IN_PROGRESS' | 'COMPLETED' | 'CANCELLED';

/** A booked time span, half-open: [startsAt, endsAt). */
export interface Period {
  startsAt: Date;
  endsAt: Date;
}

/** Adjacent periods (one ends when the next starts) don't overlap. */
export function overlaps(a: Period, b: Period): boolean {
  return a.startsAt < b.endsAt && b.startsAt < a.endsAt;
}

/** Sessions that still occupy their people. */
export const LIVE_SESSION_STATUSES: readonly TrainingSessionStatus[] = [
  'SCHEDULED',
  'IN_PROGRESS',
];

export function isLive(status: TrainingSessionStatus): boolean {
  return status === 'SCHEDULED' || status === 'IN_PROGRESS';
}

/** A SCHEDULED session whose time has passed without being started. */
export function isOverdue(
  session: { status: TrainingSessionStatus; scheduledEndAt: Date },
  now: Date,
): boolean {
  return session.status === 'SCHEDULED' && session.scheduledEndAt <= now;
}

export function assertSessionStatus(
  session: { status: TrainingSessionStatus },
  allowed: TrainingSessionStatus,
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

/**
 * The time a live session occupies: its schedule, but a running session
 * keeps its people until it actually ends (it may overrun).
 */
export function occupiedPeriod(
  session: {
    status: TrainingSessionStatus;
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
