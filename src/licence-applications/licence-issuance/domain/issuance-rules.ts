import { AppError } from '../../../common/errors/app-error.js';
import { toIsoDate } from '../../../common/time/calendar-date.js';
import type {
  ApplicationVehicleClassStatus,
  LicenceApplicationStatus,
  StageApplicability,
} from '../../../generated/prisma/enums.js';

/**
 * Licence issuance (Chunk 16): which classes the DMT endorsement must cover,
 * what blocks recording it, and the derived finalization position. Pure: the
 * services feed facts from the practical test, permit, operation and finance
 * modules (no rule is recalculated here).
 */

/** One requested class as the practical test module sees it. */
export interface IssuanceClassFact {
  applicationVehicleClassId: string;
  vehicleClassCode: string;
  classStatus: ApplicationVehicleClassStatus;
  /** The class's PRACTICAL_TEST stage applicability (null: no such stage). */
  testApplicability: StageApplicability | null;
  effectivePass: { attemptId: string; actualTestDate: Date | null } | null;
  passUnderReview: boolean;
}

export type IssuanceBlockerCode =
  | 'NO_CURRENT_CLASSES'
  | 'PRACTICAL_TEST_REQUIREMENT_UNRESOLVED'
  | 'PRACTICAL_TEST_REVIEW_REQUIRED'
  | 'PRACTICAL_TEST_NOT_PASSED';

export interface IssuanceBlocker {
  code: IssuanceBlockerCode;
  applicationVehicleClassId?: string;
  vehicleClassCode?: string;
}

/** Classes still requested (withdrawn ones keep their history, out of scope). */
export function currentClasses(
  classes: readonly IssuanceClassFact[],
): IssuanceClassFact[] {
  return classes.filter((c) => c.classStatus !== 'WITHDRAWN');
}

/**
 * Why the endorsement can't be recorded yet: every current class whose
 * practical test is required needs an effective pass (a pass under review or
 * an unconfirmed requirement never counts); an empty class set never does.
 */
export function issuanceBlockers(
  classes: readonly IssuanceClassFact[],
): IssuanceBlocker[] {
  const current = currentClasses(classes);
  if (current.length === 0) return [{ code: 'NO_CURRENT_CLASSES' }];
  const blockers: IssuanceBlocker[] = [];
  for (const c of current) {
    const of = {
      applicationVehicleClassId: c.applicationVehicleClassId,
      vehicleClassCode: c.vehicleClassCode,
    };
    if (c.testApplicability === 'CONDITIONAL') {
      blockers.push({ code: 'PRACTICAL_TEST_REQUIREMENT_UNRESOLVED', ...of });
    } else if (c.testApplicability === 'REQUIRED' && !c.effectivePass) {
      blockers.push({
        code: c.passUnderReview
          ? 'PRACTICAL_TEST_REVIEW_REQUIRED'
          : 'PRACTICAL_TEST_NOT_PASSED',
        ...of,
      });
    }
  }
  return blockers;
}

export function assertNoIssuanceBlockers(blockers: IssuanceBlocker[]): void {
  if (blockers.length === 0) return;
  throw new AppError(
    'CONFLICT',
    'INCOMPLETE_REQUIRED_PRACTICAL_TESTS',
    blockers[0].code === 'NO_CURRENT_CLASSES'
      ? 'The application has no requested classes left'
      : `Practical tests are not complete: ${blockers
          .map((b) => b.vehicleClassCode)
          .join(', ')}`,
    { blockers },
  );
}

/** The issued classes must be exactly the current ones. */
export function coverageMismatch(
  issuedClassIds: readonly string[],
  classes: readonly IssuanceClassFact[],
): { missing: string[]; unexpected: string[] } | null {
  const current = new Set(
    currentClasses(classes).map((c) => c.applicationVehicleClassId),
  );
  const issued = new Set(issuedClassIds);
  const missing = [...current].filter((id) => !issued.has(id));
  const unexpected = [...issued].filter((id) => !current.has(id));
  return missing.length === 0 && unexpected.length === 0
    ? null
    : { missing, unexpected };
}

export function assertCoverage(
  issuedClassIds: readonly string[],
  classes: readonly IssuanceClassFact[],
): void {
  if (new Set(issuedClassIds).size !== issuedClassIds.length) {
    throw new AppError(
      'BAD_REQUEST',
      'VALIDATION_FAILED',
      'Each class can be listed once',
    );
  }
  const mismatch = coverageMismatch(issuedClassIds, classes);
  if (!mismatch) return;
  const code = (ids: string[]) =>
    classes
      .filter((c) => ids.includes(c.applicationVehicleClassId))
      .map((c) => c.vehicleClassCode);
  throw new AppError(
    'CONFLICT',
    'ISSUANCE_CLASS_COVERAGE_MISMATCH',
    'The endorsement must cover exactly the classes the application still requests',
    {
      missingClassIds: mismatch.missing,
      missingClassCodes: code(mismatch.missing),
      unexpectedClassIds: mismatch.unexpected,
      unexpectedClassCodes: code(mismatch.unexpected),
    },
  );
}

export interface IssuedClassDates {
  vehicleClassCode: string;
  passDate: Date | null;
  endorsedDate: Date | null;
}

/**
 * Official dates are calendar dates: never in the future, never before the
 * passes they follow; a class's own endorsement date falls between its pass
 * and the final issue date; an expiry only when stated, after the issue.
 */
export function assertIssuanceDates(
  issuedDate: Date,
  expiryDate: Date | null,
  classes: readonly IssuedClassDates[],
  today: Date,
): void {
  if (issuedDate > today) {
    throw new AppError(
      'BAD_REQUEST',
      'LICENCE_ISSUANCE_DATE_IN_FUTURE',
      'The issue date cannot be in the future',
    );
  }
  if (expiryDate && expiryDate <= issuedDate) {
    throw new AppError(
      'BAD_REQUEST',
      'LICENCE_ISSUANCE_EXPIRY_INVALID',
      'The stated expiry must be after the issue date',
    );
  }
  for (const c of classes) {
    if (c.passDate && issuedDate < c.passDate) {
      throw new AppError(
        'BAD_REQUEST',
        'LICENCE_ISSUANCE_BEFORE_PRACTICAL_TEST',
        `Class ${c.vehicleClassCode} passed its practical test on ${toIsoDate(c.passDate)}: the endorsement can't be earlier`,
      );
    }
    if (
      c.endorsedDate &&
      (c.endorsedDate > issuedDate ||
        (c.passDate !== null && c.endorsedDate < c.passDate))
    ) {
      throw new AppError(
        'BAD_REQUEST',
        'LICENCE_ISSUANCE_ENDORSEMENT_DATE_INVALID',
        `Class ${c.vehicleClassCode}'s endorsement date must be between its practical test pass and the issue date`,
      );
    }
  }
}

// -- finalization -------------------------------------------------------------

export type FinalizationLabel =
  | 'NOT_READY'
  | 'READY_TO_RECORD'
  | 'ENDORSED_AWAITING_SETTLEMENT'
  | 'READY_TO_COMPLETE'
  | 'COMPLETED'
  | 'ABANDONED'
  | 'CANCELLED'
  | 'REJECTED';

export type FinalizationBlockerCode =
  | 'APPLICATION_NOT_ACTIVE'
  | IssuanceBlockerCode
  | 'OFFICIAL_ENDORSEMENT_NOT_CONFIRMED'
  | 'ISSUANCE_CLASS_COVERAGE_MISMATCH'
  | 'APPLICATION_OPERATIONAL_ACTIVITY_UNRESOLVED'
  | 'APPLICATION_FINANCIAL_UNINITIALIZED_OR_INCONSISTENT'
  | 'APPLICATION_OUTSTANDING_BALANCE'
  | 'APPLICATION_REFUNDABLE_CREDIT_UNRESOLVED';

export interface FinalizationFacts {
  status: LicenceApplicationStatus;
  issuanceBlockers: IssuanceBlocker[];
  /** Null: no RECORDED issuance. */
  issuance: { coverageMatches: boolean } | null;
  openAppointments: number;
  settlementBlockers: FinalizationBlockerCode[];
}

export interface FinalizationPosition {
  label: FinalizationLabel;
  blockers: FinalizationBlockerCode[];
}

const TERMINAL: Partial<Record<LicenceApplicationStatus, FinalizationLabel>> = {
  COMPLETED: 'COMPLETED',
  ABANDONED: 'ABANDONED',
  CANCELLED: 'CANCELLED',
  REJECTED: 'REJECTED',
};

/**
 * The derived stage of the final step (never a stored status): the three
 * facts (tests done, endorsement recorded, case closed) stay distinct.
 */
export function finalizationPosition(
  facts: FinalizationFacts,
): FinalizationPosition {
  const terminal = TERMINAL[facts.status];
  if (terminal) return { label: terminal, blockers: [] };
  const blockers: FinalizationBlockerCode[] = [];
  if (facts.status !== 'ACTIVE') blockers.push('APPLICATION_NOT_ACTIVE');
  blockers.push(...facts.issuanceBlockers.map((b) => b.code));
  if (!facts.issuance) blockers.push('OFFICIAL_ENDORSEMENT_NOT_CONFIRMED');
  else if (!facts.issuance.coverageMatches) {
    blockers.push('ISSUANCE_CLASS_COVERAGE_MISMATCH');
  }
  if (facts.openAppointments > 0) {
    blockers.push('APPLICATION_OPERATIONAL_ACTIVITY_UNRESOLVED');
  }
  blockers.push(...facts.settlementBlockers);
  const unique = [...new Set(blockers)];
  const endorsed =
    facts.issuance !== null &&
    facts.issuance.coverageMatches &&
    facts.issuanceBlockers.length === 0;
  let label: FinalizationLabel;
  if (endorsed) {
    label =
      unique.length === 0
        ? 'READY_TO_COMPLETE'
        : 'ENDORSED_AWAITING_SETTLEMENT';
  } else if (
    !facts.issuance &&
    facts.status === 'ACTIVE' &&
    facts.issuanceBlockers.length === 0
  ) {
    label = 'READY_TO_RECORD';
  } else {
    label = 'NOT_READY';
  }
  return { label, blockers: unique };
}
