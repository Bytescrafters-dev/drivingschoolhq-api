import type {
  LearnerPermitEntitlementStatus,
  LearnerPermitStatus,
} from '../../../generated/prisma/enums.js';

/**
 * Date-derived validity of one class entitlement (Chunk 13C). Pure: nothing
 * is ever stored as "expired". Calendar dates are UTC-midnight Dates.
 *
 * - Effective window: from the later of the document and class issue dates
 *   to the earlier of the document and class expiries, both inclusive (the
 *   permit is valid through its expiry day). A recognised earlier learner
 *   period never moves the start: it only affects practical-test timing.
 * - A reported cancellation / revocation invalidates from its official
 *   effective date; without one, from the day it was recorded, and earlier
 *   dates are UNKNOWN (the software can't tell when it took effect).
 * - Superseded or voided records are never usable as a current permit.
 */
export type PermitValidity =
  'VALID' | 'NOT_YET_VALID' | 'EXPIRED' | 'INVALIDATED' | 'UNKNOWN';

export type ValidityReason =
  | 'WITHIN_VALIDITY'
  | 'BEFORE_EFFECTIVE_START'
  | 'AFTER_EXPIRY'
  | 'CONTRADICTORY_DATES'
  | 'PERMIT_CANCELLED'
  | 'PERMIT_REVOKED'
  | 'ENTITLEMENT_CANCELLED'
  | 'ENTITLEMENT_REVOKED'
  | 'INVALIDATION_DATE_UNKNOWN'
  | 'SUPERSEDED'
  | 'ENTERED_IN_ERROR';

export interface PermitDates {
  issuedDate: Date;
  expiryDate: Date;
  status: LearnerPermitStatus;
  statusEffectiveDate: Date | null;
  /** Business date the status change was recorded (null while RECORDED). */
  statusRecordedOn: Date | null;
}

export interface EntitlementDates {
  entitlementIssuedDate: Date;
  entitlementExpiryDate: Date | null;
  status: LearnerPermitEntitlementStatus;
  statusEffectiveDate: Date | null;
  statusRecordedOn: Date | null;
}

export interface ValidityResult {
  validity: PermitValidity;
  reasons: ValidityReason[];
  effectiveFrom: Date;
  effectiveUntil: Date;
}

export function effectiveWindow(
  permit: Pick<PermitDates, 'issuedDate' | 'expiryDate'>,
  entitlement: Pick<
    EntitlementDates,
    'entitlementIssuedDate' | 'entitlementExpiryDate'
  >,
): { from: Date; until: Date } {
  const from = later(permit.issuedDate, entitlement.entitlementIssuedDate);
  const until = entitlement.entitlementExpiryDate
    ? earlier(permit.expiryDate, entitlement.entitlementExpiryDate)
    : permit.expiryDate;
  return { from, until };
}

export function validityOn(
  permit: PermitDates,
  entitlement: EntitlementDates,
  date: Date,
): ValidityResult {
  const { from, until } = effectiveWindow(permit, entitlement);
  const result = (validity: PermitValidity, ...reasons: ValidityReason[]) => ({
    validity,
    reasons,
    effectiveFrom: from,
    effectiveUntil: until,
  });
  if (permit.status === 'VOIDED' || entitlement.status === 'VOIDED') {
    return result('INVALIDATED', 'ENTERED_IN_ERROR');
  }
  if (entitlement.status === 'SUPERSEDED' || permit.status === 'SUPERSEDED') {
    return result('INVALIDATED', 'SUPERSEDED');
  }
  if (until < from) return result('UNKNOWN', 'CONTRADICTORY_DATES');

  const windowed: ValidityResult =
    date < from
      ? result('NOT_YET_VALID', 'BEFORE_EFFECTIVE_START')
      : date > until
        ? result('EXPIRED', 'AFTER_EXPIRY')
        : result('VALID', 'WITHIN_VALIDITY');

  const invalidations = [
    invalidation(permit, 'PERMIT'),
    invalidation(entitlement, 'ENTITLEMENT'),
  ].filter((i): i is Invalidation => i !== null);
  for (const i of invalidations) {
    if (i.effective && date >= i.effective) {
      return result('INVALIDATED', i.reason);
    }
  }
  for (const i of invalidations) {
    if (!i.effective && i.recordedOn && date >= i.recordedOn) {
      return result('INVALIDATED', i.reason, 'INVALIDATION_DATE_UNKNOWN');
    }
  }
  // Before an invalidation with an unknown effective date: a date that
  // would otherwise be valid can't be confirmed.
  if (
    windowed.validity === 'VALID' &&
    invalidations.some((i) => !i.effective)
  ) {
    return result('UNKNOWN', 'INVALIDATION_DATE_UNKNOWN');
  }
  return windowed;
}

interface Invalidation {
  reason: ValidityReason;
  effective: Date | null;
  recordedOn: Date | null;
}

function invalidation(
  record: {
    status: string;
    statusEffectiveDate: Date | null;
    statusRecordedOn: Date | null;
  },
  kind: 'PERMIT' | 'ENTITLEMENT',
): Invalidation | null {
  if (record.status !== 'CANCELLED' && record.status !== 'REVOKED') {
    return null;
  }
  return {
    reason: `${kind}_${record.status}` as ValidityReason,
    effective: record.statusEffectiveDate,
    recordedOn: record.statusRecordedOn,
  };
}

function later(a: Date, b: Date): Date {
  return a >= b ? a : b;
}

function earlier(a: Date, b: Date): Date {
  return a <= b ? a : b;
}
