import type {
  ApplicationVehicleClassStatus,
  LearnerPeriodContinuity,
  LearnerPermitEntitlementStatus,
  LearnerPermitIssuanceType,
  LearnerPermitStatus,
  StageProgressStatus,
} from '../../../generated/prisma/enums.js';
import { type ValidityResult, validityOn } from './permit-validity.js';

/**
 * Per-class learner permit coverage of an application and the derived
 * LEARNER_PERMIT stage progress (Chunk 13B/D). Pure.
 *
 * Coverage is about recorded issuance: a class is covered by a current
 * entitlement that hasn't been officially cancelled or revoked and, when the
 * class was withdrawn and added back after it was recorded, was reconfirmed.
 * Expiry doesn't change coverage or progress: it is a live "attention"
 * signal (and readiness says EXPIRED), so nothing needs a nightly job.
 * Withdrawn classes don't count; completed classes count as covered.
 */

export interface PermitRecord {
  id: string;
  applicationId: string;
  permitNumber: string | null;
  issuedDate: Date;
  expiryDate: Date;
  issuingOffice: string | null;
  issuanceType: LearnerPermitIssuanceType;
  previousPermitId: string | null;
  status: LearnerPermitStatus;
  statusEffectiveDate: Date | null;
  statusReason: string | null;
  statusReference: string | null;
  statusRecordedAt: Date | null;
  prerequisiteReconciliationReason: string | null;
  fileId: string | null;
  notes: string | null;
  version: number;
  clientRequestId: string | null;
  recordedAt: Date;
}

export interface EntitlementRecord {
  id: string;
  permitId: string;
  applicationVehicleClassId: string;
  entitlementIssuedDate: Date;
  entitlementExpiryDate: Date | null;
  continuity: LearnerPeriodContinuity;
  recognisedLearnerSinceDate: Date | null;
  continuityReference: string | null;
  previousEntitlementId: string | null;
  isCurrent: boolean;
  status: LearnerPermitEntitlementStatus;
  statusEffectiveDate: Date | null;
  statusRecordedAt: Date | null;
  officialRestrictions: string | null;
  notes: string | null;
  confirmedAt: Date;
  version: number;
  recordedAt: Date;
}

export interface CoverageClass {
  applicationVehicleClassId: string;
  vehicleClassId: string;
  code: string;
  status: ApplicationVehicleClassStatus;
  /** When the class was last withdrawn (amendment history), if ever. */
  lastWithdrawnAt: Date | null;
}

export type ClassCoverageStatus =
  'COVERED' | 'MISSING' | 'INVALIDATED' | 'REVIEW_REQUIRED' | 'CLASS_COMPLETED';

export interface ClassCoverageRow {
  class: CoverageClass;
  coverage: ClassCoverageStatus;
  entitlement: EntitlementRecord | null;
  permit: PermitRecord | null;
  /** Validity on the evaluated date (null without a current entitlement). */
  validity: ValidityResult | null;
}

export type AttentionCode =
  | 'EXPIRED'
  | 'NOT_YET_VALID'
  | 'VALIDITY_UNKNOWN'
  | 'INVALIDATED'
  | 'REVIEW_REQUIRED'
  | 'CONTINUITY_UNCONFIRMED';

export interface LearnerPermitProgress {
  progressStatus: StageProgressStatus;
  requiredClassCount: number;
  coveredClassCount: number;
  missingClassCodes: string[];
  attention: { code: AttentionCode; classCode: string }[];
}

/** The business date of an instant (Asia/Colombo), injected for purity. */
export type BusinessDateOf = (instant: Date) => Date;

/** Rows for the classes still on the application, in the given order. */
export function classCoverage(
  classes: CoverageClass[],
  permits: PermitRecord[],
  entitlements: EntitlementRecord[],
  date: Date,
  businessDateOf: BusinessDateOf,
): ClassCoverageRow[] {
  const permitById = new Map(permits.map((p) => [p.id, p]));
  return classes
    .filter((c) => c.status !== 'WITHDRAWN')
    .map((c) => {
      const entitlement =
        entitlements.find(
          (e) =>
            e.isCurrent &&
            e.applicationVehicleClassId === c.applicationVehicleClassId,
        ) ?? null;
      const permit = entitlement
        ? (permitById.get(entitlement.permitId) ?? null)
        : null;
      const validity =
        entitlement && permit
          ? validityOn(
              permitDates(permit, businessDateOf),
              entitlementDates(entitlement, businessDateOf),
              date,
            )
          : null;
      return {
        class: c,
        coverage: coverageOf(c, entitlement, permit),
        entitlement,
        permit,
        validity,
      };
    });
}

export function permitProgress(
  rows: ClassCoverageRow[],
): LearnerPermitProgress {
  const covered = rows.filter(
    (r) => r.coverage === 'COVERED' || r.coverage === 'CLASS_COMPLETED',
  );
  const attention: LearnerPermitProgress['attention'] = [];
  for (const row of rows) {
    if (row.coverage === 'CLASS_COMPLETED') continue;
    const classCode = row.class.code;
    if (row.coverage === 'INVALIDATED') {
      attention.push({ code: 'INVALIDATED', classCode });
    } else if (row.coverage === 'REVIEW_REQUIRED') {
      attention.push({ code: 'REVIEW_REQUIRED', classCode });
    }
    if (row.coverage === 'COVERED' && row.validity) {
      const v = row.validity.validity;
      if (v === 'EXPIRED') attention.push({ code: 'EXPIRED', classCode });
      if (v === 'NOT_YET_VALID') {
        attention.push({ code: 'NOT_YET_VALID', classCode });
      }
      if (v === 'UNKNOWN') {
        attention.push({ code: 'VALIDITY_UNKNOWN', classCode });
      }
      if (v === 'INVALIDATED') {
        attention.push({ code: 'INVALIDATED', classCode });
      }
    }
    if (row.entitlement?.continuity === 'UNCONFIRMED') {
      attention.push({ code: 'CONTINUITY_UNCONFIRMED', classCode });
    }
  }
  return {
    progressStatus:
      covered.length === 0 && rows.length > 0
        ? 'PENDING'
        : covered.length === rows.length
          ? 'COMPLETED'
          : 'IN_PROGRESS',
    requiredClassCount: rows.length,
    coveredClassCount: covered.length,
    missingClassCodes: rows
      .filter(
        (r) => r.coverage !== 'COVERED' && r.coverage !== 'CLASS_COMPLETED',
      )
      .map((r) => r.class.code),
    attention,
  };
}

function coverageOf(
  c: CoverageClass,
  entitlement: EntitlementRecord | null,
  permit: PermitRecord | null,
): ClassCoverageStatus {
  if (c.status === 'COMPLETED') return 'CLASS_COMPLETED';
  if (!entitlement || !permit) return 'MISSING';
  if (isInvalidated(entitlement.status) || isInvalidated(permit.status)) {
    return 'INVALIDATED';
  }
  if (c.lastWithdrawnAt && c.lastWithdrawnAt > entitlement.confirmedAt) {
    return 'REVIEW_REQUIRED';
  }
  return 'COVERED';
}

function isInvalidated(status: string): boolean {
  return status === 'CANCELLED' || status === 'REVOKED' || status === 'VOIDED';
}

export function permitDates(
  permit: PermitRecord,
  businessDateOf: BusinessDateOf,
) {
  return {
    issuedDate: permit.issuedDate,
    expiryDate: permit.expiryDate,
    status: permit.status,
    statusEffectiveDate: permit.statusEffectiveDate,
    statusRecordedOn: permit.statusRecordedAt
      ? businessDateOf(permit.statusRecordedAt)
      : null,
  };
}

export function entitlementDates(
  entitlement: EntitlementRecord,
  businessDateOf: BusinessDateOf,
) {
  return {
    entitlementIssuedDate: entitlement.entitlementIssuedDate,
    entitlementExpiryDate: entitlement.entitlementExpiryDate,
    status: entitlement.status,
    statusEffectiveDate: entitlement.statusEffectiveDate,
    statusRecordedOn: entitlement.statusRecordedAt
      ? businessDateOf(entitlement.statusRecordedAt)
      : null,
  };
}
