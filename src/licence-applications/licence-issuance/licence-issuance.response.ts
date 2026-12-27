import { toIsoDate } from '../../common/time/calendar-date.js';
import type { AuthenticatedTenantUser } from '../../tenant/auth/interfaces/authenticated-tenant-user.js';
import { TenantPermission } from '../../tenant/permissions/tenant-permission.js';
import { tenantRoleHasPermissions } from '../../tenant/permissions/tenant-role-permissions.js';
import { toFinancialSummaryResponse } from '../finances/application-finance.response.js';
import type { FinalizationReadiness } from './application-finalization.service.js';
import type { IssuanceClassFact } from './domain/issuance-rules.js';
import type {
  IssuanceRow,
  IssuanceView,
} from './interfaces/licence-issuance.repository.js';
import type { IssuanceOverview } from './licence-issuance.service.js';

const date = (value: Date | null) => (value ? toIsoDate(value) : null);
const has = (actor: AuthenticatedTenantUser, p: TenantPermission) =>
  tenantRoleHasPermissions(actor.role, [p]);

function classOf(c: IssuanceClassFact) {
  return {
    applicationVehicleClassId: c.applicationVehicleClassId,
    vehicleClassCode: c.vehicleClassCode,
    classStatus: c.classStatus,
    practicalTestApplicability: c.testApplicability,
    practicalTestPassed: c.effectivePass !== null,
    practicalTestPassDate: date(c.effectivePass?.actualTestDate ?? null),
    passUnderReview: c.passUnderReview,
  };
}

/** The issuance record as shown (no file URL: download separately). */
export function toIssuanceResponse(v: IssuanceView) {
  return {
    id: v.id,
    status: v.status,
    issuanceType: v.issuanceType,
    issuedDate: date(v.issuedDate),
    expiryDate: date(v.expiryDate),
    officialReference: v.officialReference,
    notes: v.notes,
    hasCopy: v.fileId !== null,
    version: v.version,
    // Recording time and actor: distinct from the official date.
    confirmed: { at: v.confirmedAt, by: v.confirmedBy },
    lastCorrected: v.lastCorrectedAt
      ? { at: v.lastCorrectedAt, by: v.lastCorrectedBy }
      : null,
    voided: v.voidedAt
      ? { at: v.voidedAt, by: v.voidedBy, reason: v.voidReason }
      : null,
    classes: v.classes.map((c) => ({
      applicationVehicleClassId: c.applicationVehicleClassId,
      vehicleClassCode: c.vehicleClassCode,
      practicalTestAttemptId: c.practicalTestAttemptId,
      practicalTestPassDate: date(c.passDate),
      learnerPermitEntitlementId: c.learnerPermitEntitlementId,
      learnerPermit: c.entitlement
        ? {
            permitId: c.entitlement.permitId,
            permitIssuedDate: date(c.entitlement.permitIssuedDate),
            permitExpiryDate: date(c.entitlement.permitExpiryDate),
            entitlementIssuedDate: date(c.entitlement.entitlementIssuedDate),
          }
        : null,
      endorsedDate: date(c.endorsedDate),
    })),
    history: v.events,
  };
}

export function toIssuanceOverviewResponse(
  actor: AuthenticatedTenantUser,
  o: IssuanceOverview,
) {
  const open = ['DRAFT', 'ACTIVE', 'ON_HOLD'].includes(o.applicationStatus);
  return {
    applicationStatus: o.applicationStatus,
    stageApplicable: o.stageApplicable,
    current: o.current ? toIssuanceResponse(o.current) : null,
    history: o.history.map(toIssuanceResponse),
    classes: o.classes.map(classOf),
    blockers: o.blockers,
    capabilities: {
      canRecord:
        o.current === null &&
        o.stageApplicable &&
        o.applicationStatus === 'ACTIVE' &&
        o.blockers.length === 0 &&
        has(actor, TenantPermission.LICENCE_ISSUANCE_RECORD),
      canAttachDocument:
        o.current !== null &&
        has(
          actor,
          open
            ? TenantPermission.LICENCE_ISSUANCE_RECORD
            : TenantPermission.LICENCE_ISSUANCE_CORRECT,
        ),
      canCorrect:
        o.current !== null &&
        has(actor, TenantPermission.LICENCE_ISSUANCE_CORRECT),
      canVoid:
        o.current !== null &&
        open &&
        has(actor, TenantPermission.LICENCE_ISSUANCE_CORRECT),
    },
  };
}

/** Compact issuance summary for the Stages accordion item. */
export function toIssuanceStageResponse(issuance: IssuanceRow | null) {
  return issuance
    ? {
        endorsementConfirmed: true,
        issuanceId: issuance.id,
        issuedDate: date(issuance.issuedDate),
        expiryDate: date(issuance.expiryDate),
        classCodes: issuance.classes.map((c) => c.vehicleClassCode),
        hasCopy: issuance.fileId !== null,
        confirmedAt: issuance.confirmedAt,
      }
    : { endorsementConfirmed: false };
}

export function toReadinessResponse(
  actor: AuthenticatedTenantUser,
  r: FinalizationReadiness,
  capabilities: Record<string, boolean>,
) {
  const finance = has(actor, TenantPermission.APPLICATION_FINANCE_VIEW);
  return {
    applicationStatus: r.applicationStatus,
    label: r.label,
    blockers: r.blockers,
    practicalTests: {
      prerequisiteMet: r.issuanceBlockers.length === 0,
      blockers: r.issuanceBlockers,
      classes: r.classes.map(classOf),
    },
    issuance: r.issuance
      ? {
          ...toIssuanceStageResponse(r.issuance),
          version: r.issuance.version,
          coverageMatches: r.coverage === null,
          missingClassIds: r.coverage?.missing ?? [],
          unexpectedClassIds: r.coverage?.unexpected ?? [],
        }
      : { endorsementConfirmed: false },
    openAppointments: r.openAppointments.map((a) => ({
      ...a,
      scheduledDate: toIsoDate(a.scheduledDate),
    })),
    // Amounts only for finance viewers; others see whether it's settled.
    financialSettlement: finance
      ? {
          ...toFinancialSummaryResponse(r.summary, r.financialSequence),
          settled:
            r.summary.initialized &&
            r.summary.outstanding === 0 &&
            r.summary.credit === 0,
        }
      : {
          settled:
            r.summary.initialized &&
            r.summary.outstanding === 0 &&
            r.summary.credit === 0,
        },
    capabilities,
  };
}
