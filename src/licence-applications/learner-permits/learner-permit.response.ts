import { toIsoDate } from '../../common/time/calendar-date.js';
import type { AuthenticatedTenantUser } from '../../tenant/auth/interfaces/authenticated-tenant-user.js';
import { TenantPermission } from '../../tenant/permissions/tenant-permission.js';
import { tenantRoleHasPermissions } from '../../tenant/permissions/tenant-role-permissions.js';
import { OPEN_STATUSES } from '../applications/interfaces/licence-application.repository.js';
import type { PermitView } from './interfaces/learner-permit.repository.js';
import type { LearnerPermitSummary } from './learner-permit-progress.service.js';
import { summaryOf } from './learner-permit-progress.service.js';
import type {
  ClassPermitReadiness,
  MinimalClassReadiness,
} from './learner-permit-readiness.service.js';
import type { PermitOverview } from './learner-permits.service.js';

const date = (value: Date | null) => (value ? toIsoDate(value) : null);
const has = (actor: AuthenticatedTenantUser, p: TenantPermission) =>
  tenantRoleHasPermissions(actor.role, [p]);

/** Compact summary (stage list, collapsed accordion). */
export function toPermitSummaryResponse(summary: LearnerPermitSummary) {
  return {
    applicability: summary.applicability,
    summaryCode: summary.summaryCode,
    progressStatus: summary.progressStatus,
    evaluatedForDate: date(summary.evaluatedForDate),
    requiredClassCount: summary.requiredClassCount,
    coveredClassCount: summary.coveredClassCount,
    missingClassCodes: summary.missingClassCodes,
    attention: summary.attention,
    classes: summary.classes.map((c) => ({
      ...c,
      effectiveFrom: date(c.effectiveFrom),
      effectiveUntil: date(c.effectiveUntil),
    })),
  };
}

export function toClassReadinessResponse(r: ClassPermitReadiness) {
  return {
    applicationVehicleClassId: r.applicationVehicleClassId,
    vehicleClassCode: r.vehicleClassCode,
    classStatus: r.classStatus,
    evaluatedForDate: date(r.evaluatedForDate),
    regulatoryVersionId: r.regulatoryVersionId,
    permitRequirement: r.permitRequirement,
    coverage: r.coverage,
    permitId: r.permitId,
    entitlementId: r.entitlementId,
    permitValidity: r.permitValidity,
    validityReasons: r.validityReasons,
    entitlementIssuedDate: date(r.entitlementIssuedDate),
    recognisedLearnerSinceDate: date(r.recognisedLearnerSinceDate),
    continuity: r.continuity,
    effectiveFrom: date(r.effectiveFrom),
    effectiveExpiryDate: date(r.effectiveExpiryDate),
    officialRestrictions: r.officialRestrictions,
    medical: r.medical,
    timing: {
      waitingPeriod: r.timing.waitingPeriod,
      waitingPeriodEndsOn: date(r.timing.waitingPeriodEndsOn),
      minimumAge: r.timing.minimumAge,
      minimumAgeReachedOn: date(r.timing.minimumAgeReachedOn),
      /** Age-and-waiting date only; never a guaranteed test date. */
      earliestPracticalTestDate: date(r.timing.earliestPracticalTestDate),
      timingRequirementsMet: r.timing.timingRequirementsMet,
      conditions: r.timing.conditions,
    },
    applicationStatus: r.applicationStatus,
    applicationStatusAllowsOfficialProgression:
      r.applicationStatusAllowsOfficialProgression,
    checks: r.checks,
    practicalTraining: r.practicalTraining,
    practicalTest: r.practicalTest,
  };
}

export function toMinimalReadinessResponse(r: MinimalClassReadiness) {
  return {
    ...r,
    evaluatedForDate: date(r.evaluatedForDate),
    effectiveExpiryDate: date(r.effectiveExpiryDate),
  };
}

export function toPermitResponse(
  actor: AuthenticatedTenantUser,
  p: PermitView,
) {
  return {
    id: p.id,
    permitNumber: p.permitNumber,
    issuedDate: date(p.issuedDate),
    expiryDate: date(p.expiryDate),
    issuingOffice: p.issuingOffice,
    issuanceType: p.issuanceType,
    previousPermitId: p.previousPermitId,
    status: p.status,
    statusEffectiveDate: date(p.statusEffectiveDate),
    statusReason: p.statusReason,
    statusReference: p.statusReference,
    statusRecordedAt: p.statusRecordedAt,
    statusRecordedBy: p.statusRecordedBy,
    prerequisiteReconciliationReason: p.prerequisiteReconciliationReason,
    hasCopy: p.fileId !== null,
    notes: p.notes,
    version: p.version,
    recordedAt: p.recordedAt,
    recordedBy: p.recordedBy,
    entitlements: p.entitlements.map((e) => ({
      id: e.id,
      applicationVehicleClassId: e.applicationVehicleClassId,
      vehicleClassCode: e.vehicleClassCode,
      entitlementIssuedDate: date(e.entitlementIssuedDate),
      entitlementExpiryDate: date(e.entitlementExpiryDate),
      continuity: e.continuity,
      recognisedLearnerSinceDate: date(e.recognisedLearnerSinceDate),
      continuityReference: e.continuityReference,
      continuityConfirmedAt: e.continuityConfirmedAt,
      continuityConfirmedBy: e.continuityConfirmedBy,
      previousEntitlementId: e.previousEntitlementId,
      isCurrent: e.isCurrent,
      status: e.status,
      statusEffectiveDate: date(e.statusEffectiveDate),
      officialRestrictions: e.officialRestrictions,
      notes: e.notes,
      version: e.version,
      recordedAt: e.recordedAt,
      recordedBy: e.recordedBy,
    })),
    history: p.events.map((ev) => ({
      id: ev.id,
      entitlementId: ev.entitlementId,
      kind: ev.kind,
      previous: ev.previous,
      next: ev.next,
      notes: ev.notes,
      withCopy: ev.fileId !== null,
      actor: ev.actor,
      createdAt: ev.createdAt,
    })),
    ...(has(actor, TenantPermission.APPLICATION_FINANCE_VIEW)
      ? { fee: p.feeRevision }
      : {}),
  };
}

export function toPermitOverviewResponse(
  actor: AuthenticatedTenantUser,
  overview: PermitOverview,
) {
  const open = OPEN_STATUSES.includes(overview.applicationStatus);
  const manage = has(actor, TenantPermission.LEARNER_PERMIT_MANAGE);
  const required = overview.state.applicability === 'REQUIRED';
  return {
    applicationStatus: overview.applicationStatus,
    summary: overview.state.stage
      ? toPermitSummaryResponse(summaryOf(overview.state))
      : null,
    classes: overview.classes.map(toClassReadinessResponse),
    guidelines: overview.guidelines.map((g) => ({
      ruleId: g.ruleId,
      ruleType: g.ruleType,
      code: g.code,
      title: g.title,
      scopeKey: g.scopeKey,
      outcome: g.outcome,
    })),
    permits: overview.permits.map((p) => toPermitResponse(actor, p)),
    capabilities: {
      canRecord: manage && open && required,
      canCorrect: has(actor, TenantPermission.LEARNER_PERMIT_CORRECT),
      /** Copies can carry identity details: front office only. */
      canDownloadCopy: manage,
      canAddFee:
        open &&
        has(actor, TenantPermission.APPLICATION_PRICE_REVISE) &&
        has(actor, TenantPermission.APPLICATION_FINANCE_VIEW),
    },
  };
}
