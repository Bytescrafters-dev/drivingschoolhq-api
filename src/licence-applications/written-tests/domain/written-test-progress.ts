import type {
  StageApplicability,
  StageProgressStatus,
  WrittenTestAttemptStatus,
  WrittenTestResult,
} from '../../../generated/prisma/enums.js';
import { hasStarted, UNRESOLVED } from './attempt-rules.js';

/**
 * An application's written-test position (Chunk 12), derived from its
 * attempts. Pure. An effective pass completes the stage; appointments,
 * attendance, failures and absences never do; cancellations count for
 * nothing.
 */

export interface AttemptFact {
  id: string;
  appointmentNumber: number;
  status: WrittenTestAttemptStatus;
  result: WrittenTestResult | null;
  scheduledDate: Date;
  scheduledTime: string | null;
  actualExamDate: Date | null;
}

export type WrittenTestSummaryCode =
  | 'NOT_SCHEDULED'
  | 'SCHEDULED'
  | 'ATTENDANCE_OVERDUE'
  | 'AWAITING_RESULT'
  | 'FOLLOW_UP'
  | 'PASSED';

export type WrittenTestQueue =
  | 'NEEDS_CONFIRMATION'
  | 'PASSED'
  | 'AWAITING'
  | 'UPCOMING'
  | 'FOLLOW_UP'
  | 'NOT_SCHEDULED';

export interface WrittenTestProgress {
  progressStatus: StageProgressStatus;
  summaryCode: WrittenTestSummaryCode;
  effectivePass: AttemptFact | null;
  unresolved: AttemptFact | null;
  /** The latest attended or absent outcome. */
  lastOutcome: AttemptFact | null;
  counts: {
    appointments: number;
    attended: number;
    passed: number;
    failed: number;
    absent: number;
    cancelled: number;
  };
  /** A pass alongside an open appointment: staff review needed. */
  needsReview: boolean;
}

const eventDate = (a: AttemptFact) =>
  (a.actualExamDate ?? a.scheduledDate).getTime();

export function writtenTestProgress(
  attempts: AttemptFact[],
  today: Date,
  nowTime: string,
): WrittenTestProgress {
  const newestFirst = [...attempts].sort(
    (x, y) =>
      eventDate(y) - eventDate(x) || y.appointmentNumber - x.appointmentNumber,
  );
  const passes = newestFirst.filter(
    (a) => a.status === 'COMPLETED' && a.result === 'PASSED',
  );
  const unresolved =
    newestFirst.find((a) => UNRESOLVED.includes(a.status)) ?? null;
  const lastOutcome =
    newestFirst.find(
      (a) => a.status === 'COMPLETED' || a.status === 'ABSENT',
    ) ?? null;
  const effectivePass = passes[0] ?? null;
  const count = (p: (a: AttemptFact) => boolean) => attempts.filter(p).length;
  const live = attempts.some((a) => a.status !== 'CANCELLED');

  const summaryCode: WrittenTestSummaryCode = effectivePass
    ? 'PASSED'
    : unresolved?.status === 'AWAITING_RESULT'
      ? 'AWAITING_RESULT'
      : unresolved
        ? hasStarted(
            unresolved.scheduledDate,
            unresolved.scheduledTime,
            today,
            nowTime,
          ) && !isToday(unresolved, today)
          ? 'ATTENDANCE_OVERDUE'
          : 'SCHEDULED'
        : lastOutcome &&
            (lastOutcome.status === 'ABSENT' || lastOutcome.result === 'FAILED')
          ? 'FOLLOW_UP'
          : 'NOT_SCHEDULED';

  return {
    progressStatus: effectivePass
      ? 'COMPLETED'
      : live
        ? 'IN_PROGRESS'
        : 'PENDING',
    summaryCode,
    effectivePass,
    unresolved,
    lastOutcome,
    counts: {
      appointments: attempts.length,
      attended: count(
        (a) => a.status === 'AWAITING_RESULT' || a.status === 'COMPLETED',
      ),
      passed: count((a) => a.status === 'COMPLETED' && a.result === 'PASSED'),
      failed: count((a) => a.status === 'COMPLETED' && a.result === 'FAILED'),
      absent: count((a) => a.status === 'ABSENT'),
      cancelled: count((a) => a.status === 'CANCELLED'),
    },
    needsReview: effectivePass !== null && unresolved !== null,
  };
}

/** A date-only appointment today is still "upcoming" during the day. */
function isToday(a: AttemptFact, today: Date): boolean {
  return (
    a.scheduledDate.getTime() === today.getTime() && a.scheduledTime === null
  );
}

/**
 * The workspace queue of an open application (exclusive, deterministic):
 * confirmation needed (unless an appointment is open) > passed > awaiting (result or overdue attendance) >
 * upcoming > follow-up (failed/absent, nothing booked) > not scheduled.
 */
export function queueOf(
  applicability: StageApplicability,
  progress: WrittenTestProgress,
): WrittenTestQueue {
  // An open appointment stays visible even while confirmation is pending.
  if (applicability === 'CONDITIONAL' && !progress.unresolved) {
    return 'NEEDS_CONFIRMATION';
  }
  switch (progress.summaryCode) {
    case 'PASSED':
      return 'PASSED';
    case 'AWAITING_RESULT':
    case 'ATTENDANCE_OVERDUE':
      return 'AWAITING';
    case 'SCHEDULED':
      return 'UPCOMING';
    case 'FOLLOW_UP':
      return 'FOLLOW_UP';
    case 'NOT_SCHEDULED':
      return 'NOT_SCHEDULED';
  }
}
