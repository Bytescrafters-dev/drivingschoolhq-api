import type { Period } from '../domain/training-period.js';

export const TRAINING_SCHEDULE_REPOSITORY = Symbol(
  'TRAINING_SCHEDULE_REPOSITORY',
);

/** A live theory or practical session someone is booked into. */
export interface TrainingWindow {
  type: 'THEORY' | 'PRACTICAL';
  sessionId: string;
  branchId: string;
  /** Practical sessions only. */
  vehicleClassCode: string | null;
  status: 'SCHEDULED' | 'IN_PROGRESS';
  scheduledStartAt: Date;
  scheduledEndAt: Date;
}

/**
 * Theory and practical training seen together: the tenant's one training
 * lock, who is booked when, and what is actually happening now. Tenant-wide
 * (people work across branches), so callers must not show other branches'
 * sessions to someone who can't see them.
 */
export interface TrainingScheduleRepository {
  /**
   * Serialises every theory and practical scheduling / execution write of a
   * tenant until the transaction ends. Always the first lock taken; then
   * the application, then the vehicle.
   */
  lock(tenantId: string): Promise<void>;
  /** Live sessions the staff member teaches that may touch the period. */
  instructorWindows(
    tenantId: string,
    tenantUserId: string,
    period: Period,
  ): Promise<TrainingWindow[]>;
  /** Live sessions the customer is booked into that may touch the period. */
  applicantWindows(
    tenantId: string,
    customerId: string,
    period: Period,
  ): Promise<TrainingWindow[]>;
  /** The practical session where they are teaching a driving turn now. */
  openTurnOfInstructor(
    tenantId: string,
    tenantUserId: string,
  ): Promise<{ sessionId: string } | null>;
  /** The theory session they are teaching now. */
  runningTheoryOf(
    tenantId: string,
    tenantUserId: string,
  ): Promise<{ sessionId: string } | null>;
}
