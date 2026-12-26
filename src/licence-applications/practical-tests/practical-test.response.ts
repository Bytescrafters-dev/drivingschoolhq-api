import { toIsoDate } from '../../common/time/calendar-date.js';
import type { AuthenticatedTenantUser } from '../../tenant/auth/interfaces/authenticated-tenant-user.js';
import { TenantPermission } from '../../tenant/permissions/tenant-permission.js';
import { tenantRoleHasPermissions } from '../../tenant/permissions/tenant-role-permissions.js';
import { OPEN_STATUSES } from '../applications/interfaces/licence-application.repository.js';
import { UNRESOLVED } from './domain/attempt-rules.js';
import type { AttemptFact } from './domain/practical-test-progress.js';
import type {
  AttemptRow,
  AttemptView,
  UnscheduledClass,
  WorkspaceAttempt,
} from './interfaces/practical-test.repository.js';
import type {
  PracticalTestClassState,
  PracticalTestState,
} from './practical-test-progress.service.js';
import type { ClassTestReadiness } from './practical-test-readiness.service.js';
import type {
  Candidate,
  DayPage,
  FollowUpPage,
} from './practical-test-workspace.service.js';
import type { PracticalTestOverview } from './practical-tests.service.js';

const date = (value: Date | null) => (value ? toIsoDate(value) : null);
const has = (actor: AuthenticatedTenantUser, p: TenantPermission) =>
  tenantRoleHasPermissions(actor.role, [p]);

function brief(a: AttemptFact | null) {
  return a
    ? {
        id: a.id,
        appointmentNumber: a.appointmentNumber,
        status: a.status,
        result: a.result,
        scheduledDate: date(a.scheduledDate),
        actualTestDate: date(a.actualTestDate),
        reviewReason: a.reviewReason,
      }
    : null;
}

/** What the caller may do with an attempt (hints; the server re-checks). */
function actionsOf(actor: AuthenticatedTenantUser, a: AttemptRow) {
  const schedule = has(actor, TenantPermission.PRACTICAL_TEST_SCHEDULE);
  const record = has(actor, TenantPermission.PRACTICAL_TEST_RECORD);
  const correct = has(actor, TenantPermission.PRACTICAL_TEST_CORRECT);
  const scheduled = a.status === 'SCHEDULED';
  const unresolved = UNRESOLVED.includes(a.status);
  return {
    canReschedule: schedule && scheduled,
    canCancel: schedule && scheduled,
    canUpdateDetails: schedule && unresolved,
    canSelectVehicle: record && unresolved,
    canCheckIn: record && scheduled && a.attendance === 'PENDING',
    canMarkAbsent: record && scheduled && a.attendance === 'PENDING',
    canMarkConducted: record && scheduled,
    canMarkNotConducted: record && scheduled,
    canRecordResult: record && unresolved,
    canCorrect: correct && a.status !== 'SCHEDULED' && a.status !== 'CANCELLED',
    canRaiseReview:
      correct &&
      a.status === 'COMPLETED' &&
      a.result === 'PASSED' &&
      a.reviewReason === null,
    canResolveReview: correct && a.reviewReason !== null,
    canAddFee:
      has(actor, TenantPermission.APPLICATION_PRICE_REVISE) &&
      has(actor, TenantPermission.APPLICATION_FINANCE_VIEW) &&
      a.status === 'COMPLETED' &&
      a.result === 'FAILED',
  };
}

/** The attempt as the trial-day screen and lists show it. */
export function toAttemptBrief(
  actor: AuthenticatedTenantUser,
  a: AttemptRow & { vehicleClassCode: string },
) {
  return {
    id: a.id,
    applicationId: a.applicationId,
    applicationVehicleClassId: a.applicationVehicleClassId,
    vehicleClassCode: a.vehicleClassCode,
    appointmentNumber: a.appointmentNumber,
    version: a.version,
    status: a.status,
    attendance: a.attendance,
    scheduledDate: date(a.scheduledDate),
    reportingTime: a.reportingTime,
    location: a.location,
    examinerName: a.examinerName,
    examReference: a.examReference,
    notes: a.appointmentNotes,
    actualTestDate: date(a.actualTestDate),
    result: a.result,
    notConductedReason: a.notConductedReason,
    absenceNotes: a.absenceNotes,
    vehicle: a.vehicleSource
      ? {
          source: a.vehicleSource,
          vehicleId: a.vehicleId,
          registrationNumber: a.vehicleRegistration,
          notes: a.vehicleNotes,
          confirmed: a.vehicleConfirmedAt !== null,
        }
      : null,
    review: a.reviewReason
      ? {
          reason: a.reviewReason,
          notes: a.reviewNotes,
          raisedAt: a.reviewRaisedAt,
        }
      : null,
    resultRecordedAt: a.resultRecordedAt,
    rescheduledFromAttemptId: a.rescheduledFromAttemptId,
    actions: actionsOf(actor, a),
  };
}

export function toAttemptResponse(
  actor: AuthenticatedTenantUser,
  a: AttemptView,
) {
  return {
    ...toAttemptBrief(actor, a),
    resultReference: a.resultReference,
    resultNotes: a.resultNotes,
    scheduledBy: a.scheduledBy,
    scheduledAt: a.scheduledAt,
    checkedIn: a.checkedInAt ? { at: a.checkedInAt, by: a.checkedInBy } : null,
    outcomeRecorded: a.outcomeRecordedAt
      ? { at: a.outcomeRecordedAt, by: a.outcomeRecordedBy }
      : null,
    // The staff member who entered the DMT result: never the examiner.
    resultRecorded: a.resultRecordedAt
      ? { at: a.resultRecordedAt, by: a.resultRecordedBy }
      : null,
    lastCorrected: a.lastCorrectedAt
      ? { at: a.lastCorrectedAt, by: a.lastCorrectedBy }
      : null,
    cancellation: a.cancelledAt
      ? { at: a.cancelledAt, by: a.cancelledBy, reason: a.cancellationReason }
      : null,
    history: a.events,
    // Money only for staff who see application finances.
    ...(has(actor, TenantPermission.APPLICATION_FINANCE_VIEW)
      ? { reExaminationFee: a.feeRevision }
      : {}),
  };
}

function classSummary(c: PracticalTestClassState) {
  const p = c.progress;
  return {
    applicationVehicleClassId: c.class.id,
    vehicleClassCode: c.class.code,
    classStatus: c.class.status,
    stageId: c.stage?.id ?? null,
    applicability: c.applicability,
    summaryCode:
      c.class.status === 'WITHDRAWN'
        ? 'WITHDRAWN'
        : c.applicability === 'EXEMPT' || !c.stage
          ? 'NOT_REQUIRED'
          : c.applicability === 'CONDITIONAL'
            ? 'PENDING_CONFIRMATION'
            : p.summaryCode,
    progressStatus: p.progressStatus,
    currentAppointment: brief(p.unresolved),
    lastOutcome: brief(p.lastOutcome),
    effectivePass: p.effectivePass
      ? {
          attemptId: p.effectivePass.id,
          actualTestDate: date(p.effectivePass.actualTestDate),
        }
      : null,
    passUnderReview: brief(p.passUnderReview),
    counts: p.counts,
  };
}

/** Compact summary (stage list, collapsed accordion). */
export function toPracticalTestSummaryResponse(state: PracticalTestState) {
  return {
    summary: state.summary,
    classes: state.classes.map(classSummary),
  };
}

/** One class's stage item: its own position plus the overall summary. */
export function toPracticalTestStageResponse(
  state: PracticalTestState,
  applicationVehicleClassId: string | null,
) {
  const c = state.classes.find((x) => x.class.id === applicationVehicleClassId);
  return {
    class: c ? classSummary(c) : null,
    overall: state.summary,
  };
}

export function toPracticalTestOverviewResponse(
  actor: AuthenticatedTenantUser,
  overview: PracticalTestOverview,
  page: { page: number; pageSize: number },
) {
  const open = OPEN_STATUSES.includes(overview.applicationStatus);
  return {
    ...toPracticalTestSummaryResponse(overview.state),
    applicationStatus: overview.applicationStatus,
    history: {
      items: overview.history.items.map((a) => toAttemptResponse(actor, a)),
      page: page.page,
      pageSize: page.pageSize,
      total: overview.history.total,
    },
    capabilities: {
      canSchedule:
        overview.applicationStatus === 'ACTIVE' &&
        has(actor, TenantPermission.PRACTICAL_TEST_SCHEDULE),
      canRecord: open && has(actor, TenantPermission.PRACTICAL_TEST_RECORD),
      canCorrect: has(actor, TenantPermission.PRACTICAL_TEST_CORRECT),
    },
  };
}

export function toReadinessResponse(date: Date, list: ClassTestReadiness[]) {
  return {
    evaluatedForDate: toIsoDate(date),
    classes: list.map((r) => ({
      applicationVehicleClassId: r.applicationVehicleClassId,
      vehicleClassCode: r.vehicleClassCode,
      classStatus: r.classStatus,
      applicability: r.applicability,
      status: r.status,
      blockers: r.blockers,
      warnings: r.warnings,
      permit: r.permit
        ? {
            validity: r.permit.validity,
            effectiveExpiryDate: date_(r.permit.effectiveExpiryDate),
            earliestPracticalTestDate: date_(
              r.permit.earliestPracticalTestDate,
            ),
          }
        : null,
      vehicleRestrictions: r.vehicleRestrictions,
      practicalTraining: r.practicalTraining,
      writtenTest: r.writtenTest,
    })),
  };
}

const date_ = date;

export function toDayResponse(actor: AuthenticatedTenantUser, page: DayPage) {
  return {
    from: toIsoDate(page.from),
    to: toIsoDate(page.to),
    items: page.items.map((g) => ({
      application: g.application,
      scheduledDate: toIsoDate(g.scheduledDate),
      attempts: g.attempts.map((a) => ({
        ...toAttemptBrief(actor, a),
        resultRecordedBy: (a as WorkspaceAttempt).resultRecordedBy,
      })),
    })),
    total: page.total,
    metrics: page.metrics,
    truncated: page.truncated,
  };
}

export function toFollowUpResponse(
  actor: AuthenticatedTenantUser,
  page: FollowUpPage,
) {
  return {
    mode: page.mode,
    attempts: page.attempts.map((a) => ({
      ...toAttemptBrief(actor, a),
      application: a.application,
    })),
    classes: page.classes.map((c: UnscheduledClass) => ({
      application: c.application,
      applicationVehicleClassId: c.applicationVehicleClassId,
      vehicleClassCode: c.vehicleClassCode,
      lastOutcome: c.lastOutcome
        ? { ...c.lastOutcome, scheduledDate: date(c.lastOutcome.scheduledDate) }
        : null,
    })),
    total: page.total,
    truncated: page.truncated,
  };
}

export function toCandidateResponse(
  actor: AuthenticatedTenantUser,
  c: Candidate,
) {
  return {
    application: c.application,
    photo: c.photo,
    date: toIsoDate(c.date),
    scheduledOnDate: c.attempts.length > 0,
    attempts: c.attempts.map((a) => toAttemptBrief(actor, a)),
    otherAppointments: c.otherAppointments.map((o) => ({
      ...o,
      scheduledDate: toIsoDate(o.scheduledDate),
    })),
    classes: c.classes,
  };
}
