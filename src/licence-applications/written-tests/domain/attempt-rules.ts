import { AppError } from '../../../common/errors/app-error.js';
import { BUSINESS_TIME_ZONE } from '../../../common/time/calendar-date.js';
import type { WrittenTestAttemptStatus } from '../../../generated/prisma/enums.js';

/** Appointments still waiting for attendance or a result. */
export const UNRESOLVED: readonly WrittenTestAttemptStatus[] = [
  'SCHEDULED',
  'AWAITING_RESULT',
];

/** Allowed status changes per command (central). */
export const WRITTEN_TEST_TRANSITIONS = {
  reschedule: ['SCHEDULED'],
  cancel: ['SCHEDULED'],
  correctAppointment: ['SCHEDULED'],
  recordAttendance: ['SCHEDULED'],
  recordResult: ['SCHEDULED', 'AWAITING_RESULT'],
  correctResult: ['AWAITING_RESULT', 'COMPLETED', 'ABSENT'],
  reExaminationFee: ['COMPLETED'],
} as const satisfies Record<string, readonly WrittenTestAttemptStatus[]>;

export type WrittenTestAction = keyof typeof WRITTEN_TEST_TRANSITIONS;

export function assertWrittenTestTransition(
  status: WrittenTestAttemptStatus,
  action: WrittenTestAction,
): void {
  const allowed: readonly WrittenTestAttemptStatus[] =
    WRITTEN_TEST_TRANSITIONS[action];
  if (!allowed.includes(status)) {
    throw new AppError(
      'CONFLICT',
      'INVALID_WRITTEN_TEST_TRANSITION',
      `Not possible while the appointment is ${status}`,
      { status, action },
    );
  }
}

const timeFormat = new Intl.DateTimeFormat('en-GB', {
  timeZone: BUSINESS_TIME_ZONE,
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** The current Colombo wall-clock time as "HH:mm". */
export function businessTimeNow(now: Date): string {
  return timeFormat.format(now);
}

/** Whether an appointment's day (and time, when known) has started. */
export function hasStarted(
  scheduledDate: Date,
  scheduledTime: string | null,
  today: Date,
  nowTime: string,
): boolean {
  if (scheduledDate < today) return true;
  if (scheduledDate > today) return false;
  return scheduledTime === null || scheduledTime <= nowTime;
}

/** A new appointment is today or later; today's must not have passed. */
export function assertFutureAppointment(
  scheduledDate: Date,
  scheduledTime: string | null,
  today: Date,
  nowTime: string,
): void {
  if (
    scheduledDate < today ||
    (scheduledDate.getTime() === today.getTime() &&
      scheduledTime !== null &&
      scheduledTime < nowTime)
  ) {
    throw new AppError(
      'BAD_REQUEST',
      'EXAM_APPOINTMENT_IN_PAST',
      'Appointments are recorded for today or a later date (record past exams through the historical record)',
    );
  }
}

/** Actual exam dates are facts: never in the future. */
export function assertPastEvent(date: Date, today: Date): void {
  if (date > today) {
    throw new AppError(
      'BAD_REQUEST',
      'EXAM_EVENT_IN_FUTURE',
      'The exam date cannot be in the future',
    );
  }
}

/** Absence only once the appointment has started (no automatic absence). */
export function assertAbsenceAllowed(
  scheduledDate: Date,
  scheduledTime: string | null,
  today: Date,
  nowTime: string,
): void {
  if (!hasStarted(scheduledDate, scheduledTime, today, nowTime)) {
    throw new AppError(
      'CONFLICT',
      'EXAM_NOT_YET_HELD',
      'Absence can be recorded once the appointment has started',
    );
  }
}

/** Optional score: 0 ≤ score ≤ maximum; never used to decide pass/fail. */
export function assertScore(
  score: number | null,
  maximumScore: number | null,
): void {
  if (
    (score !== null && score < 0) ||
    (maximumScore !== null && maximumScore <= 0) ||
    (score !== null && maximumScore !== null && score > maximumScore)
  ) {
    throw new AppError(
      'BAD_REQUEST',
      'WRITTEN_TEST_SCORE_INVALID',
      'The score must be between 0 and the maximum score',
    );
  }
}
