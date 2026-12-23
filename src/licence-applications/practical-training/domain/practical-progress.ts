import type {
  PracticalAttendanceStatus,
  PracticalSessionStatus,
  PracticalTrainingOutcome,
  StageApplicability,
  StageProgressStatus,
} from '../../../generated/prisma/enums.js';
import { isLive } from '../../training-schedule/domain/training-period.js';

/**
 * One requested class's practical training position, derived from its
 * bookings and driving turns. Pure.
 *
 * - Progress is per cycle: cycle 1 at the start, +1 per explicit reopening.
 * - COMPLETED: a booking of the current cycle got SUFFICIENT (the earliest
 *   one; later outcomes in the same cycle never undo it). Attendance, turns
 *   and driving time never complete anything.
 * - IN_PROGRESS: anything booked in the current cycle, or reopened.
 * - PENDING: nothing yet (or everything cancelled).
 */

export interface ProgressTurn {
  startedAt: Date;
  endedAt: Date | null;
  durationSeconds: number | null;
}

export interface ProgressBooking {
  id: string;
  cycle: number;
  attendanceStatus: PracticalAttendanceStatus;
  outcome: PracticalTrainingOutcome | null;
  feedback: string | null;
  outcomeRecordedAt: Date | null;
  outcomeRecordedByTenantUserId: string | null;
  turns: ProgressTurn[];
  session: {
    id: string;
    status: PracticalSessionStatus;
    scheduledStartAt: Date;
    scheduledEndAt: Date;
  };
}

export type PracticalSummaryCode =
  | 'NOT_SCHEDULED'
  | 'REOPENED'
  | 'SCHEDULED'
  | 'IN_SESSION'
  | 'AWAITING_FEEDBACK'
  | 'FURTHER_TRAINING_REQUIRED'
  | 'NEEDS_RESCHEDULING'
  | 'COMPLETED';

export interface TrainingMetrics {
  bookings: number;
  attended: number;
  absent: number;
  cancelled: number;
  /** Attended but never drove. */
  attendedWithoutDriving: number;
  /** Finished driving turns and their recorded time. */
  drivingTurns: number;
  drivingSeconds: number;
  pendingFeedback: number;
}

export interface PracticalProgress {
  currentCycle: number;
  progressStatus: StageProgressStatus;
  summaryCode: PracticalSummaryCode;
  completion: { bookingId: string; at: Date; byTenantUserId: string } | null;
  latestOutcome: {
    outcome: PracticalTrainingOutcome;
    feedback: string;
    at: Date;
  } | null;
  needsFurtherTraining: boolean;
  needsRescheduling: boolean;
  current: TrainingMetrics;
  lifetime: TrainingMetrics;
  /** Outstanding bookings of live sessions, soonest first (any cycle). */
  upcoming: ProgressBooking[];
}

export function finishedTurns(b: ProgressBooking): ProgressTurn[] {
  return b.turns.filter((t) => t.endedAt !== null);
}

/** They drove (again) since the last assessment, or were never assessed. */
export function awaitsFeedback(b: ProgressBooking): boolean {
  if (b.attendanceStatus !== 'ATTENDED') return false;
  return finishedTurns(b).some(
    (t) => b.outcomeRecordedAt === null || t.startedAt > b.outcomeRecordedAt,
  );
}

function metrics(bookings: ProgressBooking[]): TrainingMetrics {
  const count = (status: PracticalAttendanceStatus) =>
    bookings.filter((b) => b.attendanceStatus === status).length;
  const turns = bookings.flatMap(finishedTurns);
  return {
    bookings: bookings.length - count('CANCELLED'),
    attended: count('ATTENDED'),
    absent: count('ABSENT'),
    cancelled: count('CANCELLED'),
    attendedWithoutDriving: bookings.filter(
      (b) =>
        b.attendanceStatus === 'ATTENDED' &&
        b.turns.length === 0 &&
        !isLive(b.session.status),
    ).length,
    drivingTurns: turns.length,
    drivingSeconds: turns.reduce((sum, t) => sum + t.durationSeconds!, 0),
    pendingFeedback: bookings.filter(awaitsFeedback).length,
  };
}

export function practicalProgress(
  bookings: ProgressBooking[],
  currentCycle: number,
): PracticalProgress {
  const current = bookings.filter((b) => b.cycle === currentCycle);
  const bySession = (x: ProgressBooking, y: ProgressBooking) =>
    x.session.scheduledStartAt.getTime() -
      y.session.scheduledStartAt.getTime() || (x.id < y.id ? -1 : 1);
  const assessed = current
    .filter((b) => b.attendanceStatus === 'ATTENDED' && b.outcome !== null)
    .sort(
      (x, y) =>
        x.outcomeRecordedAt!.getTime() - y.outcomeRecordedAt!.getTime() ||
        (x.id < y.id ? -1 : 1),
    );
  const sufficient = assessed.find((b) => b.outcome === 'SUFFICIENT');
  const latest = assessed.at(-1) ?? null;
  const upcoming = bookings
    .filter((b) => b.attendanceStatus === 'PENDING' && isLive(b.session.status))
    .sort(bySession);
  const scheduled = upcoming.some((b) => b.cycle === currentCycle);
  const inSession = current.some(
    (b) =>
      b.attendanceStatus === 'ATTENDED' && b.session.status === 'IN_PROGRESS',
  );
  const feedbackDue = current.some(awaitsFeedback);
  const last = current
    .filter(
      (b) =>
        b.attendanceStatus === 'ATTENDED' || b.attendanceStatus === 'ABSENT',
    )
    .sort(bySession)
    .at(-1);
  const idle = !sufficient && !scheduled && !inSession && !feedbackDue;
  const lastMissed =
    last !== undefined &&
    (last.attendanceStatus === 'ABSENT' || last.turns.length === 0);
  const needsRescheduling = idle && lastMissed;
  const needsFurtherTraining =
    idle && !lastMissed && latest?.outcome === 'MORE_TRAINING_REQUIRED';
  const active = current.some((b) => b.attendanceStatus !== 'CANCELLED');
  const reopened = currentCycle > 1;

  return {
    currentCycle,
    progressStatus: sufficient
      ? 'COMPLETED'
      : active || reopened
        ? 'IN_PROGRESS'
        : 'PENDING',
    summaryCode: sufficient
      ? 'COMPLETED'
      : inSession
        ? 'IN_SESSION'
        : scheduled
          ? 'SCHEDULED'
          : feedbackDue
            ? 'AWAITING_FEEDBACK'
            : needsRescheduling
              ? 'NEEDS_RESCHEDULING'
              : needsFurtherTraining
                ? 'FURTHER_TRAINING_REQUIRED'
                : reopened
                  ? 'REOPENED'
                  : 'NOT_SCHEDULED',
    completion: sufficient
      ? {
          bookingId: sufficient.id,
          at: sufficient.outcomeRecordedAt!,
          byTenantUserId: sufficient.outcomeRecordedByTenantUserId!,
        }
      : null,
    latestOutcome: latest && {
      outcome: latest.outcome!,
      feedback: latest.feedback!,
      at: latest.outcomeRecordedAt!,
    },
    needsFurtherTraining,
    needsRescheduling,
    current: metrics(current),
    lifetime: metrics(bookings),
    upcoming,
  };
}

/** The application's overall position (derived from its classes on read). */
export type OverallPracticalStatus =
  'NOT_REQUIRED' | 'PENDING' | 'IN_PROGRESS' | 'COMPLETED';

export function overallPractical(
  classes: {
    applicability: StageApplicability | null;
    withdrawn: boolean;
    progressStatus: StageProgressStatus;
  }[],
): { status: OverallPracticalStatus; completed: number; total: number } {
  const counted = classes.filter(
    (c) =>
      !c.withdrawn &&
      (c.applicability === 'REQUIRED' || c.applicability === 'OPTIONAL'),
  );
  const completed = counted.filter(
    (c) => c.progressStatus === 'COMPLETED',
  ).length;
  const status: OverallPracticalStatus =
    counted.length === 0
      ? 'NOT_REQUIRED'
      : completed === counted.length
        ? 'COMPLETED'
        : counted.some((c) => c.progressStatus !== 'PENDING')
          ? 'IN_PROGRESS'
          : 'PENDING';
  return { status, completed, total: counted.length };
}
