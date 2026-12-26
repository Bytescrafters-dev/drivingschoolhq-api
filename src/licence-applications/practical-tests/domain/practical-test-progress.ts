import type {
  ApplicationVehicleClassStatus,
  MedicalRestrictionType,
  PracticalTestAttemptStatus,
  PracticalTestResult,
  PracticalTestReviewReason,
  PracticalTestVehicleSource,
  StageApplicability,
  StageProgressStatus,
} from '../../../generated/prisma/enums.js';
import { UNRESOLVED } from './attempt-rules.js';

/**
 * A requested class's official practical test position (Chunk 15), derived
 * from its attempts. Pure. Only an effective pass (no open review, recorded
 * while the class was requested) completes the class; appointments,
 * failures, absences and tests not conducted never do.
 */

export interface AttemptFact {
  id: string;
  appointmentNumber: number;
  status: PracticalTestAttemptStatus;
  result: PracticalTestResult | null;
  scheduledDate: Date;
  scheduledAt: Date;
  actualTestDate: Date | null;
  outcomeRecordedAt: Date | null;
  resultRecordedAt: Date | null;
  reviewReason: PracticalTestReviewReason | null;
}

export type ClassTestSummaryCode =
  | 'NOT_SCHEDULED'
  | 'SCHEDULED'
  | 'OVERDUE'
  | 'AWAITING_RESULT'
  | 'FOLLOW_UP'
  | 'REVIEW_REQUIRED'
  | 'PASSED';

export interface ClassTestProgress {
  progressStatus: StageProgressStatus;
  summaryCode: ClassTestSummaryCode;
  effectivePass: AttemptFact | null;
  /** The latest pass that doesn't count while its review is open. */
  passUnderReview: AttemptFact | null;
  unresolved: AttemptFact | null;
  /** The latest completed, absent or not-conducted attempt. */
  lastOutcome: AttemptFact | null;
  counts: {
    appointments: number;
    examined: number;
    passed: number;
    failed: number;
    absent: number;
    notConducted: number;
    cancelled: number;
  };
}

const newest = (x: AttemptFact, y: AttemptFact) =>
  y.appointmentNumber - x.appointmentNumber;

const isPass = (a: AttemptFact) =>
  a.status === 'COMPLETED' && a.result === 'PASSED';

/**
 * `lastWithdrawnAt`: the class's latest withdrawal; a pass recorded before it
 * never counts for the class added back (a new test is needed).
 */
export function classTestProgress(
  attempts: AttemptFact[],
  lastWithdrawnAt: Date | null,
  today: Date,
): ClassTestProgress {
  const ordered = [...attempts].sort(newest);
  const sinceWithdrawal = (at: Date | null) =>
    lastWithdrawnAt === null || (at !== null && at > lastWithdrawnAt);
  const passes = ordered.filter(
    (a) => isPass(a) && sinceWithdrawal(a.resultRecordedAt),
  );
  const effectivePass = passes.find((a) => a.reviewReason === null) ?? null;
  const passUnderReview = effectivePass
    ? null
    : (passes.find((a) => a.reviewReason !== null) ?? null);
  const unresolved = ordered.find((a) => UNRESOLVED.includes(a.status)) ?? null;
  const lastOutcome =
    ordered.find(
      (a) =>
        a.status === 'COMPLETED' ||
        a.status === 'ABSENT' ||
        a.status === 'NOT_CONDUCTED',
    ) ?? null;
  const current = ordered.some(
    (a) =>
      a.status !== 'CANCELLED' &&
      (UNRESOLVED.includes(a.status) ||
        sinceWithdrawal(a.outcomeRecordedAt ?? a.scheduledAt)),
  );
  const count = (p: (a: AttemptFact) => boolean) => attempts.filter(p).length;

  const summaryCode: ClassTestSummaryCode = effectivePass
    ? 'PASSED'
    : passUnderReview
      ? 'REVIEW_REQUIRED'
      : unresolved?.status === 'AWAITING_RESULT'
        ? 'AWAITING_RESULT'
        : unresolved
          ? unresolved.scheduledDate < today
            ? 'OVERDUE'
            : 'SCHEDULED'
          : lastOutcome &&
              lastOutcome.result !== 'PASSED' &&
              sinceWithdrawal(lastOutcome.outcomeRecordedAt)
            ? 'FOLLOW_UP'
            : 'NOT_SCHEDULED';

  return {
    progressStatus: effectivePass
      ? 'COMPLETED'
      : current
        ? 'IN_PROGRESS'
        : 'PENDING',
    summaryCode,
    effectivePass,
    passUnderReview,
    unresolved,
    lastOutcome,
    counts: {
      appointments: attempts.length,
      examined: count((a) => a.status === 'COMPLETED'),
      passed: count(isPass),
      failed: count((a) => a.status === 'COMPLETED' && a.result === 'FAILED'),
      absent: count((a) => a.status === 'ABSENT'),
      notConducted: count((a) => a.status === 'NOT_CONDUCTED'),
      cancelled: count((a) => a.status === 'CANCELLED'),
    },
  };
}

/** The class facts the application summary needs. */
export interface ClassRequirementFact {
  classStatus: ApplicationVehicleClassStatus;
  applicability: StageApplicability | null;
  progress: ClassTestProgress;
}

export type PracticalTestOverallStatus =
  'NOT_REQUIRED' | 'PENDING' | 'IN_PROGRESS' | 'COMPLETED';

export interface PracticalTestApplicationSummary {
  status: PracticalTestOverallStatus;
  /** Current classes (not withdrawn) that must pass. */
  requiredClasses: number;
  passedClasses: number;
  /** Passes recorded but under review (they don't count). */
  reviewBlockedClasses: number;
  /** Current classes whose test requirement awaits DMT confirmation. */
  unresolvedClasses: number;
  /**
   * The practical test prerequisite of licence issuance (Chunk 16): every
   * current required class passed, none unresolved, and at least one current
   * class. Never "issued" or "complete".
   */
  prerequisiteMet: boolean;
}

/**
 * Derived on read, never stored. An empty class set never counts as done; a
 * genuine all-exempt configuration is NOT_REQUIRED (prerequisite met).
 */
export function applicationTestSummary(
  classes: ClassRequirementFact[],
): PracticalTestApplicationSummary {
  const current = classes.filter((c) => c.classStatus !== 'WITHDRAWN');
  const required = current.filter((c) => c.applicability === 'REQUIRED');
  const unresolved = current.filter((c) => c.applicability === 'CONDITIONAL');
  const passed = required.filter((c) => c.progress.effectivePass !== null);
  const reviewBlocked = required.filter(
    (c) => c.progress.passUnderReview !== null,
  );
  const started = required.some((c) => c.progress.progressStatus !== 'PENDING');
  const allPassed =
    required.length > 0 &&
    passed.length === required.length &&
    unresolved.length === 0;
  const status: PracticalTestOverallStatus =
    current.length > 0 && required.length === 0 && unresolved.length === 0
      ? 'NOT_REQUIRED'
      : allPassed
        ? 'COMPLETED'
        : started || passed.length > 0
          ? 'IN_PROGRESS'
          : 'PENDING';
  return {
    status,
    requiredClasses: required.length,
    passedClasses: passed.length,
    reviewBlockedClasses: reviewBlocked.length,
    unresolvedClasses: unresolved.length,
    prerequisiteMet: status === 'COMPLETED' || status === 'NOT_REQUIRED',
  };
}

/** Medical restrictions that matter for the trial vehicle (shown, not enforced). */
export const VEHICLE_RESTRICTIONS: readonly MedicalRestrictionType[] = [
  'APPLICANT_OWNED_VEHICLE_REQUIRED',
  'ADAPTED_VEHICLE_REQUIRED',
  'AUTOMATIC_TRANSMISSION_ONLY',
];

export function vehicleRestrictionsOf(
  restrictions: readonly MedicalRestrictionType[],
): MedicalRestrictionType[] {
  return VEHICLE_RESTRICTIONS.filter((r) => restrictions.includes(r));
}

/**
 * A pass with the applicant's own vehicle required but another (or no)
 * vehicle recorded is kept, under review. Ownership is never verified: the
 * DMT examiner checks it at the trial.
 */
export function vehicleRequirementUnmet(
  restrictions: readonly MedicalRestrictionType[],
  source: PracticalTestVehicleSource | null,
): boolean {
  return (
    restrictions.includes('APPLICANT_OWNED_VEHICLE_REQUIRED') &&
    source !== 'CUSTOMER_OWNED'
  );
}
