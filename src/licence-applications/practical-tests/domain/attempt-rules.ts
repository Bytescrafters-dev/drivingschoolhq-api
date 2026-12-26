import { AppError } from '../../../common/errors/app-error.js';
import type { PracticalTestAttemptStatus } from '../../../generated/prisma/enums.js';

/** Appointments still waiting for a disposition or a result. */
export const UNRESOLVED: readonly PracticalTestAttemptStatus[] = [
  'SCHEDULED',
  'AWAITING_RESULT',
];

/** Allowed statuses per command (central). */
export const PRACTICAL_TEST_TRANSITIONS = {
  reschedule: ['SCHEDULED'],
  cancel: ['SCHEDULED'],
  updateDetails: ['SCHEDULED', 'AWAITING_RESULT'],
  selectVehicle: ['SCHEDULED', 'AWAITING_RESULT'],
  checkIn: ['SCHEDULED'],
  markAbsent: ['SCHEDULED'],
  markConducted: ['SCHEDULED'],
  markNotConducted: ['SCHEDULED'],
  recordResult: ['SCHEDULED', 'AWAITING_RESULT'],
  correct: ['AWAITING_RESULT', 'COMPLETED', 'ABSENT', 'NOT_CONDUCTED'],
  review: ['COMPLETED'],
} as const satisfies Record<string, readonly PracticalTestAttemptStatus[]>;

export type PracticalTestAction = keyof typeof PRACTICAL_TEST_TRANSITIONS;

export function assertPracticalTestTransition(
  status: PracticalTestAttemptStatus,
  action: PracticalTestAction,
): void {
  const allowed: readonly PracticalTestAttemptStatus[] =
    PRACTICAL_TEST_TRANSITIONS[action];
  if (!allowed.includes(status)) {
    throw new AppError(
      'CONFLICT',
      'INVALID_PRACTICAL_TEST_TRANSITION',
      `Not possible while the practical test is ${status}`,
      { status, action },
    );
  }
}

/** A new appointment is for today or a later date (date-only trials). */
export function assertAppointmentDate(scheduledDate: Date, today: Date): void {
  if (scheduledDate < today) {
    throw new AppError(
      'BAD_REQUEST',
      'PRACTICAL_TEST_DATE_IN_PAST',
      'Practical tests are scheduled for today or a later date',
    );
  }
}

/** Attendance and dispositions only once the trial day has come. */
export function assertTrialDayReached(scheduledDate: Date, today: Date): void {
  if (scheduledDate > today) {
    throw new AppError(
      'CONFLICT',
      'PRACTICAL_TEST_NOT_YET_DUE',
      'This can be recorded on or after the trial date',
      { scheduledDate },
    );
  }
}

/** The official test date: a fact, never future, never before the appointment. */
export function assertActualTestDate(
  actual: Date,
  scheduledDate: Date,
  today: Date,
): void {
  if (actual > today) {
    throw new AppError(
      'BAD_REQUEST',
      'PRACTICAL_TEST_DATE_IN_FUTURE',
      'The test date cannot be in the future',
    );
  }
  if (actual < scheduledDate) {
    throw new AppError(
      'BAD_REQUEST',
      'PRACTICAL_TEST_DATE_BEFORE_APPOINTMENT',
      'The test date is before the appointment date (reschedule instead)',
    );
  }
}

/** Registration numbers as typed, normalised for comparison and display. */
export function normaliseRegistration(value: string): string {
  return value.trim().toUpperCase().replace(/\s+/g, ' ');
}
