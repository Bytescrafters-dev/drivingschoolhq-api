import type { AuthenticatedTenantUser } from '../../tenant/auth/interfaces/authenticated-tenant-user.js';
import { TenantPermission } from '../../tenant/permissions/tenant-permission.js';
import { tenantRoleHasPermissions } from '../../tenant/permissions/tenant-role-permissions.js';
import { isOverdue } from './domain/session-rules.js';
import type {
  ParticipantRow,
  RosterEntry,
  SessionCounts,
  SessionRow,
  SessionView,
} from './interfaces/theory-training.repository.js';
import type {
  ApplicationTheoryOverview,
  FollowUps,
} from './theory-applications.service.js';
import type { TheoryState } from './theory-progress.service.js';
import type { SessionListing } from './theory-sessions.service.js';

export function toSessionResponse(
  session: SessionView,
  counts: SessionCounts,
  now: Date,
) {
  return {
    id: session.id,
    title: session.title,
    status: session.status,
    scheduledStartAt: session.scheduledStartAt,
    scheduledEndAt: session.scheduledEndAt,
    actualStartAt: session.actualStartAt,
    actualEndAt: session.actualEndAt,
    branch: session.branch,
    trainer: session.trainer,
    capacity: session.capacity,
    language: session.language,
    location: session.location,
    counts,
    isOverdue: isOverdue(session, now),
    isFull: session.capacity !== null && counts.enrolled >= session.capacity,
    isOverCapacity:
      session.capacity !== null && counts.enrolled > session.capacity,
  };
}

export function toSessionListResponse(
  listing: SessionListing,
  page: { page: number; pageSize: number },
) {
  return {
    items: listing.items.map(({ session, counts }) =>
      toSessionResponse(session, counts, listing.now),
    ),
    total: listing.total,
    page: page.page,
    pageSize: page.pageSize,
  };
}

export function toSessionDetailResponse(
  actor: AuthenticatedTenantUser,
  detail: {
    session: SessionView;
    counts: SessionCounts;
    roster: RosterEntry[];
    now: Date;
  },
) {
  const { session, counts, now } = detail;
  return {
    ...toSessionResponse(session, counts, now),
    capabilities: sessionCapabilities(actor, session, now),
    participants: toRosterResponse(detail.roster),
    notes: session.notes,
    createdBy: session.createdBy,
    createdAt: session.createdAt,
    startedBy: session.startedBy,
    completedBy: session.completedBy,
    cancellation: session.cancelledAt
      ? {
          at: session.cancelledAt,
          by: session.cancelledBy,
          reason: session.cancellationReason,
        }
      : null,
  };
}

// -- bookings, classroom, application side ------------------------------------

export function toParticipantResponse(p: ParticipantRow) {
  return {
    id: p.id,
    sessionId: p.sessionId,
    applicationId: p.applicationId,
    cycle: p.cycle,
    attendanceStatus: p.attendanceStatus,
    attendanceSource: p.attendanceSource,
    attendedAt: p.attendedAt,
    outcome: p.outcome,
    feedback: p.feedback,
    outcomeRecordedAt: p.outcomeRecordedAt,
    walkIn: p.walkIn,
    enrolledAt: p.enrolledAt,
    rescheduledFromParticipantId: p.rescheduledFromParticipantId,
  };
}

/** Minimal roster: number, name, photo flag (no identity numbers or money). */
export function toRosterResponse(roster: RosterEntry[]) {
  return roster.map((r) => ({
    ...toParticipantResponse(r),
    application: {
      id: r.application.id,
      applicationNumber: r.application.applicationNumber,
      status: r.application.status,
      nameWithInitials: r.application.nameWithInitials,
      hasPhoto: r.application.photoFileId !== null,
    },
    absenceNotes: r.absenceNotes,
    attendanceRecordedBy: r.attendanceRecordedBy,
    outcomeRecordedBy: r.outcomeRecordedBy,
    enrolledBy: r.enrolledBy,
    cancellation: r.cancelledAt
      ? { at: r.cancelledAt, by: r.cancelledBy, reason: r.cancellationReason }
      : null,
  }));
}

const has = (actor: AuthenticatedTenantUser, p: TenantPermission) =>
  tenantRoleHasPermissions(actor.role, [p]);

/** UI hints only: every action re-checks on the server. */
export function sessionCapabilities(
  actor: AuthenticatedTenantUser,
  session: SessionRow,
  now: Date,
) {
  const isTrainer = session.trainerTenantUserId === actor.id;
  const manage = has(actor, TenantPermission.THEORY_TRAINING_MANAGE);
  const record =
    isTrainer || has(actor, TenantPermission.THEORY_TRAINING_RECORD);
  const startBlocker =
    session.status !== 'SCHEDULED'
      ? 'SESSION_NOT_SCHEDULED'
      : !session.trainerTenantUserId
        ? 'TRAINER_REQUIRED'
        : !isTrainer
          ? 'ASSIGNED_TRAINER_ONLY'
          : null;
  return {
    canStart: startBlocker === null,
    startBlocker,
    canComplete: session.status === 'IN_PROGRESS' && isTrainer,
    canRecordAttendance: session.status === 'IN_PROGRESS' && record,
    canRecordOutcome:
      (session.status === 'IN_PROGRESS' || session.status === 'COMPLETED') &&
      record,
    canEnrol:
      manage && session.status === 'SCHEDULED' && !isOverdue(session, now),
    canEnrolWalkIn: manage && session.status === 'IN_PROGRESS',
    canAssignTrainer: manage && session.status === 'SCHEDULED',
    canEdit: manage && session.status === 'SCHEDULED',
    canCancel: manage && session.status === 'SCHEDULED',
  };
}

/** Compact summary (stage list / collapsed accordion). */
export function toTheorySummaryResponse(state: TheoryState) {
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
    currentCycle: p.currentCycle,
    currentCycleOutcome: p.currentCycleOutcome,
    needsFurtherTraining: p.needsFurtherTraining,
    needsRescheduling: p.needsRescheduling,
    counts: p.counts,
    nextSessionAt: p.nextBooking?.session.scheduledStartAt ?? null,
    completedAt: p.completion?.at ?? null,
  };
}

export function toApplicationTheoryResponse(
  actor: AuthenticatedTenantUser,
  overview: ApplicationTheoryOverview,
  page: { page: number; pageSize: number },
) {
  const { state } = overview;
  const manage = has(actor, TenantPermission.THEORY_TRAINING_MANAGE);
  const bookable =
    overview.applicationOpen &&
    (state.applicability === 'REQUIRED' || state.applicability === 'OPTIONAL');
  return {
    stageId: state.stage?.id ?? null,
    summary: {
      ...toTheorySummaryResponse(state),
      completedByTenantUserId:
        state.progress.completion?.byTenantUserId ?? null,
      nextSession: overview.nextSession
        ? {
            id: overview.nextSession.id,
            title: overview.nextSession.title,
            scheduledStartAt: overview.nextSession.scheduledStartAt,
            scheduledEndAt: overview.nextSession.scheduledEndAt,
            status: overview.nextSession.status,
            location: overview.nextSession.location,
            trainer: overview.nextSession.trainer,
          }
        : null,
    },
    capabilities: {
      canSchedule: manage && bookable && !state.progress.completion,
      canReopen:
        has(actor, TenantPermission.THEORY_TRAINING_CORRECT) &&
        bookable &&
        state.progress.completion !== null,
    },
    history: {
      items: overview.history.items.map((h) => ({
        ...toParticipantResponse(h),
        session: h.session,
        absenceNotes: h.absenceNotes,
        attendanceRecordedBy: h.attendanceRecordedBy,
        outcomeRecordedBy: h.outcomeRecordedBy,
        enrolledBy: h.enrolledBy,
        cancellation: h.cancelledAt
          ? {
              at: h.cancelledAt,
              by: h.cancelledBy,
              reason: h.cancellationReason,
            }
          : null,
        events: h.events,
      })),
      total: overview.history.total,
      page: page.page,
      pageSize: page.pageSize,
    },
  };
}

export function toFollowUpsResponse(f: FollowUps) {
  const sessions = (rows: FollowUps['overdueSessions']) =>
    rows.map(({ session, counts }) =>
      toSessionResponse(session, counts, f.now),
    );
  return {
    counts: f.counts,
    furtherTraining: f.furtherTraining,
    needsRescheduling: f.needsRescheduling,
    pendingFeedback: f.pendingFeedback,
    overdueSessions: sessions(f.overdueSessions),
    unassignedUpcoming: sessions(f.unassignedUpcoming),
  };
}
