import { AppError } from '../../../common/errors/app-error.js';

export function sessionNotFound(): AppError {
  return new AppError(
    'NOT_FOUND',
    'PRACTICAL_SESSION_NOT_FOUND',
    'Practical training session not found',
  );
}

export function participantNotFound(): AppError {
  return new AppError(
    'NOT_FOUND',
    'PRACTICAL_PARTICIPANT_NOT_FOUND',
    'Booking not found',
  );
}

export function turnNotFound(): AppError {
  return new AppError(
    'NOT_FOUND',
    'DRIVING_TURN_NOT_FOUND',
    'Driving turn not found',
  );
}

export function duplicateEnrolment(): AppError {
  return new AppError(
    'CONFLICT',
    'DUPLICATE_ENROLMENT',
    'This application is already booked into the session',
  );
}

export function requestIdReused(): AppError {
  return new AppError(
    'CONFLICT',
    'REQUEST_ID_REUSED',
    'This request id was already used for a different request',
  );
}

export function vehicleInTraining(): AppError {
  return new AppError(
    'CONFLICT',
    'VEHICLE_IN_TRAINING',
    'The vehicle is still in another running session',
  );
}

const TURN_MESSAGE = {
  APPLICANT: 'This applicant is already driving: end that turn first',
  INSTRUCTOR: 'You are already teaching a driving turn: end it first',
  VEHICLE: 'This vehicle is already being driven: end that turn first',
} as const;

/** One open turn per applicant, instructor and vehicle; never overridable. */
export function turnConflict(who: keyof typeof TURN_MESSAGE): AppError {
  return new AppError(
    'CONFLICT',
    `${who}_DRIVING_IN_PROGRESS`,
    TURN_MESSAGE[who],
  );
}

export function requiredText(
  value: string | null | undefined,
  code = 'REASON_REQUIRED',
  message = 'Give a reason',
): string {
  const text = value?.trim();
  if (!text) throw new AppError('BAD_REQUEST', code, message);
  return text;
}
