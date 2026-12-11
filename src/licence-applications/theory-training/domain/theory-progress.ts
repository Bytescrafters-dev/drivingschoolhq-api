import type {
  StageProgressStatus,
  TheoryAttendanceStatus,
  TheorySessionStatus,
  TheoryTrainingOutcome,
} from '../../../generated/prisma/enums.js';
import { LIVE_SESSION_STATUSES } from './session-rules.js';

/**
 * An application's written-test training position (Chunk 11), derived from
 * its bookings. Pure.
 *
 * - Progress is per cycle: cycle 1 at the start, +1 per explicit reopening.
 *   Only bookings made in the current cycle count.
 * - COMPLETED: an attended booking of the current cycle got SUFFICIENT
 *   (the earliest one completes it; later outcomes in the same cycle never
 *   undo it; staff reopen explicitly). Attendance or the number of classes
 *   never completes it.
 * - IN_PROGRESS: any booking of the current cycle that isn't cancelled.
 * - PENDING: nothing yet (or everything cancelled).
 */

export interface ProgressBooking {
  id: string;
  cycle: number;
  attendanceStatus: TheoryAttendanceStatus;
  outcome: TheoryTrainingOutcome | null;
  outcomeRecordedAt: Date | null;
  outcomeRecordedByTenantUserId: string | null;
  session: {
    id: string;
    status: TheorySessionStatus;
    scheduledStartAt: Date;
    scheduledEndAt: Date;
  };
}

export type TheorySummaryCode =
  | 'NOT_SCHEDULED'
  | 'SCHEDULED'
  | 'AWAITING_FEEDBACK'
  | 'FURTHER_TRAINING_REQUIRED'
  | 'NEEDS_RESCHEDULING'
  | 'COMPLETED';

export interface TheoryProgress {
  currentCycle: number;
  progressStatus: StageProgressStatus;
  summaryCode: TheorySummaryCode;
  /** The booking whose SUFFICIENT outcome completed the current cycle. */
  completion: {
    bookingId: string;
    at: Date;
    byTenantUserId: string;
  } | null;
  currentCycleOutcome: TheoryTrainingOutcome | null;
  needsFurtherTraining: boolean;
  needsRescheduling: boolean;
  /** Counts over all history (attendance statistics). */
  counts: {
    enrolled: number;
    attended: number;
    absent: number;
    cancelled: number;
    pendingFeedback: number;
    upcoming: number;
  };
  /** The earliest upcoming booking (any cycle). */
  nextBooking: ProgressBooking | null;
}

/** A booking still waiting for its class (a live session, not yet marked). */
export function isUpcoming(b: ProgressBooking): boolean {
  return (
    b.attendanceStatus === 'PENDING' &&
    LIVE_SESSION_STATUSES.includes(b.session.status)
  );
}

export function theoryProgress(
  bookings: ProgressBooking[],
  currentCycle: number,
): TheoryProgress {
  const current = bookings.filter((b) => b.cycle === currentCycle);
  const byOutcomeTime = (x: ProgressBooking, y: ProgressBooking) =>
    x.outcomeRecordedAt!.getTime() - y.outcomeRecordedAt!.getTime() ||
    (x.id < y.id ? -1 : 1);
  const withOutcome = current
    .filter((b) => b.attendanceStatus === 'ATTENDED' && b.outcome !== null)
    .sort(byOutcomeTime);
  const sufficient = withOutcome.find((b) => b.outcome === 'SUFFICIENT');
  const upcoming = bookings
    .filter(isUpcoming)
    .sort(
      (x, y) =>
        x.session.scheduledStartAt.getTime() -
        y.session.scheduledStartAt.getTime(),
    );
  const currentUpcoming = upcoming.filter((b) => b.cycle === currentCycle);
  const pendingFeedback = (rows: ProgressBooking[]) =>
    rows.filter((b) => b.attendanceStatus === 'ATTENDED' && b.outcome === null)
      .length;

  const latestOutcome = withOutcome.at(-1)?.outcome ?? null;
  // The latest class the applicant was marked for (attended or absent).
  const lastResolved = current
    .filter(
      (b) =>
        b.attendanceStatus === 'ATTENDED' || b.attendanceStatus === 'ABSENT',
    )
    .sort(
      (x, y) =>
        x.session.scheduledStartAt.getTime() -
        y.session.scheduledStartAt.getTime(),
    )
    .at(-1);
  const needsFurtherTraining =
    !sufficient &&
    latestOutcome === 'MORE_TRAINING_REQUIRED' &&
    currentUpcoming.length === 0;
  const needsRescheduling =
    !sufficient &&
    !needsFurtherTraining &&
    lastResolved?.attendanceStatus === 'ABSENT' &&
    currentUpcoming.length === 0;
  const awaitingFeedback = pendingFeedback(current) > 0;
  const active = current.some((b) => b.attendanceStatus !== 'CANCELLED');

  return {
    currentCycle,
    progressStatus: sufficient
      ? 'COMPLETED'
      : active
        ? 'IN_PROGRESS'
        : 'PENDING',
    summaryCode: sufficient
      ? 'COMPLETED'
      : currentUpcoming.length > 0
        ? 'SCHEDULED'
        : awaitingFeedback
          ? 'AWAITING_FEEDBACK'
          : needsFurtherTraining
            ? 'FURTHER_TRAINING_REQUIRED'
            : needsRescheduling
              ? 'NEEDS_RESCHEDULING'
              : 'NOT_SCHEDULED',
    completion: sufficient
      ? {
          bookingId: sufficient.id,
          at: sufficient.outcomeRecordedAt!,
          byTenantUserId: sufficient.outcomeRecordedByTenantUserId!,
        }
      : null,
    currentCycleOutcome: sufficient ? 'SUFFICIENT' : latestOutcome,
    needsFurtherTraining,
    needsRescheduling,
    counts: {
      enrolled: bookings.filter((b) => b.attendanceStatus !== 'CANCELLED')
        .length,
      attended: bookings.filter((b) => b.attendanceStatus === 'ATTENDED')
        .length,
      absent: bookings.filter((b) => b.attendanceStatus === 'ABSENT').length,
      cancelled: bookings.filter((b) => b.attendanceStatus === 'CANCELLED')
        .length,
      pendingFeedback: pendingFeedback(bookings),
      upcoming: upcoming.length,
    },
    nextBooking: upcoming[0] ?? null,
  };
}
