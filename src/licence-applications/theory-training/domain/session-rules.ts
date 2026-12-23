import { AppError } from '../../../common/errors/app-error.js';

// The time and lifecycle rules theory and practical sessions share.
export {
  assertSessionStatus,
  isOverdue,
  LIVE_SESSION_STATUSES,
  occupiedPeriod,
  overlaps,
  type Period,
  validateSchedule,
} from '../../training-schedule/domain/training-period.js';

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

export function duplicateEnrolment(): AppError {
  return new AppError(
    'CONFLICT',
    'DUPLICATE_ENROLMENT',
    'This application is already booked into the session',
  );
}
