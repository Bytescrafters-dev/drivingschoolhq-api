import { toIsoDate } from '../../common/time/calendar-date.js';
import type { AuthenticatedTenantUser } from '../../tenant/auth/interfaces/authenticated-tenant-user.js';
import { TenantPermission } from '../../tenant/permissions/tenant-permission.js';
import { tenantRoleHasPermissions } from '../../tenant/permissions/tenant-role-permissions.js';
import { OPEN_STATUSES } from '../applications/interfaces/licence-application.repository.js';
import type { Readiness } from './domain/readiness.js';
import { requiredAcknowledgements } from './domain/readiness.js';
import type { AttemptFact } from './domain/written-test-progress.js';
import type { AttemptView } from './interfaces/written-test.repository.js';
import type { QueuePage } from './written-test-queue.service.js';
import type { WrittenTestState } from './written-test-progress.service.js';
import type { WrittenTestOverview } from './written-tests.service.js';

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
        scheduledTime: a.scheduledTime,
        actualExamDate: date(a.actualExamDate),
      }
    : null;
}

/** Compact summary (stage list, collapsed accordion, workspace rows). */
export function toWrittenTestSummaryResponse(state: WrittenTestState) {
  const p = state.progress;
  return {
    applicability: state.applicability,
    summaryCode:
      state.applicability === 'EXEMPT'
        ? 'NOT_REQUIRED'
        : state.applicability === 'CONDITIONAL'
          ? 'PENDING_CONFIRMATION'
          : p.summaryCode,
    progressStatus: p.progressStatus,
    currentAppointment: brief(p.unresolved),
    lastOutcome: brief(p.lastOutcome),
    effectivePass: p.effectivePass
      ? {
          attemptId: p.effectivePass.id,
          actualExamDate: date(p.effectivePass.actualExamDate),
        }
      : null,
    counts: p.counts,
    needsReview: p.needsReview,
  };
}

export function toAttemptResponse(
  actor: AuthenticatedTenantUser,
  a: AttemptView,
) {
  return {
    id: a.id,
    applicationId: a.applicationId,
    appointmentNumber: a.appointmentNumber,
    status: a.status,
    historical: a.historical,
    version: a.version,
    appointment: {
      scheduledDate: date(a.scheduledDate),
      scheduledTime: a.scheduledTime,
      location: a.location,
      language: a.language,
      method: a.method,
      examReference: a.examReference,
      notes: a.appointmentNotes,
    },
    actualExamDate: date(a.actualExamDate),
    absenceNotes: a.absenceNotes,
    result: a.result,
    score: a.score,
    maximumScore: a.maximumScore,
    resultReference: a.resultReference,
    resultNotes: a.resultNotes,
    rescheduledFromAttemptId: a.rescheduledFromAttemptId,
    scheduledBy: a.scheduledBy,
    scheduledAt: a.scheduledAt,
    attendance: a.attendanceRecordedAt
      ? {
          recordedAt: a.attendanceRecordedAt,
          recordedBy: a.attendanceRecordedBy,
        }
      : null,
    resultRecorded: a.resultRecordedAt
      ? { recordedAt: a.resultRecordedAt, recordedBy: a.resultRecordedBy }
      : null,
    cancellation: a.cancelledAt
      ? { at: a.cancelledAt, by: a.cancelledBy, reason: a.cancellationReason }
      : null,
    acknowledgements: a.acknowledgements,
    history: a.events,
    // Money only for staff who see application finances.
    ...(has(actor, TenantPermission.APPLICATION_FINANCE_VIEW)
      ? { reExaminationFee: a.feeRevision }
      : {}),
  };
}

export function toWrittenTestOverviewResponse(
  actor: AuthenticatedTenantUser,
  overview: WrittenTestOverview,
  page: { page: number; pageSize: number },
) {
  const { state } = overview;
  const open = OPEN_STATUSES.includes(overview.applicationStatus);
  const manage = has(actor, TenantPermission.WRITTEN_TEST_MANAGE);
  const applies =
    state.applicability === 'REQUIRED' || state.applicability === 'OPTIONAL';
  const p = state.progress;
  return {
    stageId: state.stage?.id ?? null,
    applicationStatus: overview.applicationStatus,
    summary: {
      ...toWrittenTestSummaryResponse(state),
      onHold: overview.applicationStatus === 'ON_HOLD',
      // An external appointment left open when the case closed.
      closedWithOpenAppointment: !open && p.unresolved !== null,
    },
    capabilities: {
      canSchedule:
        manage &&
        overview.applicationStatus === 'ACTIVE' &&
        applies &&
        !p.unresolved &&
        !p.effectivePass,
      canRecordOutcome: manage && open && p.unresolved !== null,
      canCorrect: has(actor, TenantPermission.WRITTEN_TEST_CORRECT),
      canRecordHistorical:
        has(actor, TenantPermission.WRITTEN_TEST_CORRECT) &&
        open &&
        applies &&
        !p.unresolved,
      canAddFee:
        open &&
        has(actor, TenantPermission.APPLICATION_PRICE_REVISE) &&
        has(actor, TenantPermission.APPLICATION_FINANCE_VIEW),
    },
    history: {
      items: overview.history.items.map((a) => toAttemptResponse(actor, a)),
      total: overview.history.total,
      page: page.page,
      pageSize: page.pageSize,
    },
  };
}

export function toReadinessResponse(at: Date, readiness: Readiness) {
  return {
    date: toIsoDate(at),
    blockers: readiness.blockers,
    warnings: readiness.warnings.map((w) => ({
      ...w,
      key:
        w.code === 'REGULATORY_GUIDELINE'
          ? `REGULATORY_GUIDELINE:${String(w.details.ruleCode)}`
          : w.code,
    })),
    acknowledgementsRequired: requiredAcknowledgements(readiness),
    fingerprint: readiness.fingerprint,
  };
}

export function toQueueResponse(
  actor: AuthenticatedTenantUser,
  page: QueuePage,
  query: { page: number; pageSize: number },
) {
  const manage = has(actor, TenantPermission.WRITTEN_TEST_MANAGE);
  return {
    items: page.items.map((r) => {
      const open = r.progress.unresolved;
      return {
        application: {
          id: r.application.id,
          applicationNumber: r.application.applicationNumber,
          status: r.application.status,
          nameWithInitials: r.application.nameWithInitials,
          hasPhoto: r.application.hasPhoto,
          applicationType: r.application.applicationType,
        },
        applicability: r.application.writtenTestApplicability,
        queue: r.queue,
        summaryCode: r.progress.summaryCode,
        progressStatus: r.progress.progressStatus,
        currentAppointment: brief(open),
        lastOutcome: brief(r.progress.lastOutcome),
        counts: r.progress.counts,
        relevantDate: date(r.relevantDate),
        theory: r.theory
          ? {
              summaryCode: r.theory.summaryCode,
              progressStatus: r.theory.progressStatus,
            }
          : null,
        onHold: r.application.status === 'ON_HOLD',
        // A pass next to an open appointment: staff review needed.
        needsReview: r.progress.needsReview,
        actions: {
          canSchedule:
            manage &&
            r.application.status === 'ACTIVE' &&
            (r.queue === 'NOT_SCHEDULED' || r.queue === 'FOLLOW_UP'),
          canRecordOutcome: manage && open !== null,
        },
      };
    }),
    total: page.total,
    counts: page.counts,
    truncated: page.truncated,
    page: query.page,
    pageSize: query.pageSize,
  };
}
