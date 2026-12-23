import type {
  PracticalAssignmentStatus,
  PracticalSessionStatus,
} from '../../../generated/prisma/enums.js';
import { isOverdue } from '../../training-schedule/domain/training-period.js';

export interface SessionFacts {
  status: PracticalSessionStatus;
  scheduledStartAt: Date;
  scheduledEndAt: Date;
  vehicleId: string | null;
  revision: number;
}

export interface AssignmentFacts {
  status: PracticalAssignmentStatus;
  sessionRevision: number;
}

/** Why a session doesn't take ordinary bookings (first reason that applies). */
export type BookingBlocker =
  | 'SESSION_NOT_SCHEDULED'
  | 'SESSION_OVERDUE'
  | 'SESSION_START_PASSED'
  | 'VEHICLE_REQUIRED'
  | 'INSTRUCTOR_REQUIRED'
  | 'INSTRUCTOR_ACCEPTANCE_PENDING'
  | 'INSTRUCTOR_DECLINED'
  | 'INSTRUCTOR_WITHDREW';

/**
 * The stored facts only: whether the vehicle and instructor are still
 * usable is checked separately (it can change without touching the session).
 */
export function bookingBlocker(
  session: SessionFacts,
  assignment: AssignmentFacts | null,
  now: Date,
): BookingBlocker | null {
  if (session.status !== 'SCHEDULED') return 'SESSION_NOT_SCHEDULED';
  if (isOverdue(session, now)) return 'SESSION_OVERDUE';
  if (session.scheduledStartAt <= now) return 'SESSION_START_PASSED';
  return acceptanceBlocker(session, assignment);
}

/** Vehicle assigned and the current details accepted by the instructor. */
export function acceptanceBlocker(
  session: SessionFacts,
  assignment: AssignmentFacts | null,
): BookingBlocker | null {
  if (!session.vehicleId) return 'VEHICLE_REQUIRED';
  if (!assignment) return 'INSTRUCTOR_REQUIRED';
  switch (assignment.status) {
    case 'DECLINED':
      return 'INSTRUCTOR_DECLINED';
    case 'WITHDRAWN':
      return 'INSTRUCTOR_WITHDREW';
    case 'PENDING_ACCEPTANCE':
      return 'INSTRUCTOR_ACCEPTANCE_PENDING';
    case 'ACCEPTED':
      // Material changes always replace the assignment; never trust an
      // acceptance of older details.
      return assignment.sessionRevision === session.revision
        ? null
        : 'INSTRUCTOR_ACCEPTANCE_PENDING';
  }
}

export type SessionLabel =
  | 'AWAITING_VEHICLE'
  | 'AWAITING_INSTRUCTOR'
  | 'AWAITING_ACCEPTANCE'
  | 'INSTRUCTOR_DECLINED'
  | 'INSTRUCTOR_WITHDREW'
  | 'OPEN_FOR_ENROLMENT'
  | 'NEEDS_REVIEW'
  | 'OVERDUE'
  | 'IN_PROGRESS'
  | 'COMPLETED'
  | 'CANCELLED';

/** One display label (derived, never stored). */
export function sessionLabel(
  session: SessionFacts,
  assignment: AssignmentFacts | null,
  resourceBlocker: string | null,
  now: Date,
): SessionLabel {
  if (session.status !== 'SCHEDULED') return session.status;
  switch (bookingBlocker(session, assignment, now)) {
    case 'SESSION_OVERDUE':
      return 'OVERDUE';
    case 'INSTRUCTOR_DECLINED':
      return 'INSTRUCTOR_DECLINED';
    case 'INSTRUCTOR_WITHDREW':
      return 'INSTRUCTOR_WITHDREW';
    case 'VEHICLE_REQUIRED':
      return 'AWAITING_VEHICLE';
    case 'INSTRUCTOR_REQUIRED':
      return 'AWAITING_INSTRUCTOR';
    case 'INSTRUCTOR_ACCEPTANCE_PENDING':
      return 'AWAITING_ACCEPTANCE';
    case null:
      return resourceBlocker ? 'NEEDS_REVIEW' : 'OPEN_FOR_ENROLMENT';
    default:
      return 'NEEDS_REVIEW';
  }
}
