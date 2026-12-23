import { toIsoDate } from '../../common/time/calendar-date.js';
import type { AuthenticatedTenantUser } from '../../tenant/auth/interfaces/authenticated-tenant-user.js';
import { TenantPermission } from '../../tenant/permissions/tenant-permission.js';
import { isOverdue } from '../training-schedule/domain/training-period.js';
import type { PracticalProgress } from './domain/practical-progress.js';
import {
  bookingBlocker,
  acceptanceBlocker,
  sessionLabel,
} from './domain/session-state.js';
import type {
  AssignmentView,
  HistoryEntry,
  ParticipantPeople,
  ParticipantRow,
  RosterEntry,
  TurnRow,
} from './interfaces/practical-training.repository.js';
import type {
  PracticalFollowUps,
  PracticalOverview,
} from './practical-applications.service.js';
import type { PracticalState } from './practical-progress.service.js';
import type { DrivingReadiness } from './practical-readiness.service.js';
import {
  hasPermission,
  isAcceptedInstructor,
  isAssigned,
} from './practical-session-access.service.js';
import type {
  SessionDetail,
  SessionItem,
  SessionListing,
} from './practical-sessions.service.js';

const P = TenantPermission;

export function toSessionResponse(
  { session: s, counts, resourceBlocker }: SessionItem,
  now: Date,
) {
  const blocker = bookingBlocker(s, s.assignment, now) ?? resourceBlocker;
  return {
    id: s.id,
    status: s.status,
    /** Derived for display; never a stored status. */
    label: sessionLabel(s, s.assignment, resourceBlocker, now),
    revision: s.revision,
    vehicleClass: s.vehicleClass,
    branch: s.branch,
    scheduledStartAt: s.scheduledStartAt,
    scheduledEndAt: s.scheduledEndAt,
    actualStartAt: s.actualStartAt,
    actualEndAt: s.actualEndAt,
    location: s.location,
    capacity: s.capacity,
    vehicle: s.vehicle && {
      id: s.vehicle.id,
      registrationNumber: s.vehicle.registrationNumber,
      make: s.vehicle.make,
      model: s.vehicle.model,
      transmission: s.vehicle.transmission,
      hasDualControls: s.vehicle.hasDualControls,
    },
    assignment: s.assignment && toAssignmentResponse(s.assignment),
    counts,
    canAcceptBookings: blocker === null,
    bookingBlocker: blocker,
    isOverdue: isOverdue(s, now),
    isOverrunning: s.status === 'IN_PROGRESS' && s.scheduledEndAt <= now,
    isFull: s.capacity !== null && counts.enrolled >= s.capacity,
    isOverCapacity: s.capacity !== null && counts.enrolled > s.capacity,
  };
}

export function toAssignmentResponse(a: AssignmentView) {
  return {
    id: a.id,
    instructorProfileId: a.instructorProfileId,
    instructor: a.instructor,
    status: a.status,
    revision: a.sessionRevision,
    assignedAt: a.assignedAt,
    assignedBy: a.assignedBy,
    note: a.note,
    acceptedAt: a.acceptedAt,
    respondedAt: a.respondedAt,
    responseReason: a.responseReason,
    supersededAt: a.supersededAt,
    supersededReason: a.supersededReason,
  };
}

export function toSessionListResponse(
  listing: SessionListing,
  page: { page: number; pageSize: number },
) {
  return {
    items: listing.items.map((item) => toSessionResponse(item, listing.now)),
    total: listing.total,
    page: page.page,
    pageSize: page.pageSize,
  };
}

export function toSessionDetailResponse(
  actor: AuthenticatedTenantUser,
  detail: SessionDetail,
) {
  const { session: s, now } = detail;
  const { startKm, endKm, startException, endException } = s.odometer;
  return {
    ...toSessionResponse(detail, now),
    notes: s.notes,
    completionNotes: s.completionNotes,
    odometer: {
      currentKm: s.vehicle?.currentOdometerKm ?? null,
      startKm,
      startException,
      endKm,
      endException,
      /**
       * Of the whole session; null (unknown) without both readings, or when
       * the odometer was corrected in between.
       */
      distanceKm:
        startKm !== null && endKm !== null && !detail.odometerCorrected
          ? endKm - startKm
          : null,
      corrected: detail.odometerCorrected,
    },
    createdBy: s.createdBy,
    createdAt: s.createdAt,
    startedBy: s.startedBy,
    completedBy: s.completedBy,
    cancellation: s.cancelledAt
      ? {
          at: s.cancelledAt,
          by: s.cancelledBy,
          reason: s.cancellationReason,
        }
      : null,
    capabilities: sessionCapabilities(actor, detail),
    /** Every offer and answer, newest first. */
    assignments: detail.assignments.map(toAssignmentResponse),
    participants: detail.roster.map(toRosterResponse),
  };
}

/** UI hints only: every action re-checks on the server. */
export function sessionCapabilities(
  actor: AuthenticatedTenantUser,
  { session: s, counts, resourceBlocker, now }: SessionItem & { now: Date },
) {
  const manage = hasPermission(actor, P.PRACTICAL_TRAINING_MANAGE);
  const mine = isAssigned(actor, s.assignment);
  const accepted = isAcceptedInstructor(actor, {
    session: s,
    assignment: s.assignment,
  });
  const roster = manage || accepted;
  const record = accepted || hasPermission(actor, P.PRACTICAL_TRAINING_RECORD);
  const scheduled = s.status === 'SCHEDULED';
  const running = s.status === 'IN_PROGRESS';
  const pending = mine && s.assignment?.status === 'PENDING_ACCEPTANCE';
  const acceptBlocker = !scheduled
    ? 'SESSION_NOT_SCHEDULED'
    : !pending
      ? 'ASSIGNMENT_NOT_PENDING'
      : !s.vehicleId
        ? 'VEHICLE_REQUIRED'
        : isOverdue(s, now)
          ? 'SESSION_OVERDUE'
          : resourceBlocker;
  const startBlocker = !scheduled
    ? 'SESSION_NOT_SCHEDULED'
    : !mine
      ? 'ASSIGNED_INSTRUCTOR_ONLY'
      : acceptanceBlocker(s, s.assignment);
  return {
    canEdit: manage && scheduled,
    canSetVehicle: manage && scheduled,
    canSetInstructor: manage && scheduled,
    canCancel: manage && scheduled,
    canAccept: acceptBlocker === null,
    acceptBlocker,
    canDecline: scheduled && pending,
    canWithdrawAcceptance:
      scheduled && mine && s.assignment?.status === 'ACCEPTED',
    canEnrol:
      roster &&
      bookingBlocker(s, s.assignment, now) === null &&
      resourceBlocker === null,
    canEnrolWalkIn: roster && running,
    canStart: startBlocker === null,
    startBlocker,
    canRecordAttendance: record && running,
    canStartTurn: accepted && running,
    canComplete: accepted && running && counts.openTurns === 0,
    canRecordOutcome: accepted && (running || s.status === 'COMPLETED'),
    canCorrect:
      hasPermission(actor, P.PRACTICAL_TRAINING_CORRECT) &&
      (running || s.status === 'COMPLETED'),
  };
}

export function toTurnResponse(t: TurnRow) {
  return {
    id: t.id,
    startedAt: t.startedAt,
    endedAt: t.endedAt,
    /** Whole seconds, only once ended. */
    durationSeconds: t.durationSeconds,
    authorization: t.authorization,
    existingLicenceNote: t.existingLicenceNote,
    notes: t.notes,
  };
}

function toBookingResponse(p: ParticipantRow, turns: TurnRow[]) {
  const finished = turns.filter((t) => t.endedAt !== null);
  return {
    id: p.id,
    sessionId: p.sessionId,
    applicationId: p.applicationId,
    applicationVehicleClassId: p.applicationVehicleClassId,
    cycle: p.cycle,
    attendanceStatus: p.attendanceStatus,
    attendanceSource: p.attendanceSource,
    attendedAt: p.attendedAt,
    absenceNotes: p.absenceNotes,
    noDrivingReason: p.noDrivingReason,
    outcome: p.outcome,
    feedback: p.feedback,
    outcomeRecordedAt: p.outcomeRecordedAt,
    enrolmentSource: p.enrolmentSource,
    walkIn: p.walkIn,
    /** Booked with open driving conditions (see the live readiness). */
    conditional: p.conditional,
    enrolledAt: p.enrolledAt,
    rescheduledFromParticipantId: p.rescheduledFromParticipantId,
    activeTurn: activeTurn(turns),
    turns: turns.map(toTurnResponse),
    drivingSeconds: finished.reduce((n, t) => n + t.durationSeconds!, 0),
    feedbackDue:
      p.attendanceStatus === 'ATTENDED' &&
      finished.some(
        (t) =>
          p.outcomeRecordedAt === null || t.startedAt > p.outcomeRecordedAt,
      ),
  };
}

function activeTurn(turns: TurnRow[]) {
  const open = turns.find((t) => t.endedAt === null);
  return open ? { id: open.id, startedAt: open.startedAt } : null;
}

function toPeopleResponse(p: ParticipantPeople) {
  return {
    attendanceRecordedBy: p.attendanceRecordedBy,
    outcomeRecordedBy: p.outcomeRecordedBy,
    enrolledBy: p.enrolledBy,
    cancellation: p.cancelledAt
      ? { at: p.cancelledAt, by: p.cancelledBy, reason: p.cancellationReason }
      : null,
  };
}

/** Minimal roster: number, name, photo flag (no identity numbers or money). */
export function toRosterResponse(r: RosterEntry) {
  return {
    ...toBookingResponse(r, r.turns),
    ...toPeopleResponse(r),
    classStatus: r.classStatus,
    application: {
      id: r.application.id,
      applicationNumber: r.application.applicationNumber,
      status: r.application.status,
      nameWithInitials: r.application.nameWithInitials,
      hasPhoto: r.application.photoFileId !== null,
    },
  };
}

export function toHistoryResponse(
  history: { items: HistoryEntry[]; total: number },
  page: { page: number; pageSize: number },
) {
  return {
    items: history.items.map((h) => ({
      ...toBookingResponse(h, h.turns),
      ...toPeopleResponse(h),
      vehicleClass: h.vehicleClass,
      session: h.session,
      events: h.events,
    })),
    total: history.total,
    page: page.page,
    pageSize: page.pageSize,
  };
}

/** What an instructor may know: conditions and restrictions, no records. */
export function toReadinessResponse(readiness: DrivingReadiness | null) {
  if (!readiness) return null;
  const { permit, conditions } = readiness;
  return {
    evaluatedForDate: toIsoDate(permit.evaluatedForDate),
    /** Nothing recorded stands in the way (never "eligible"). */
    clear: conditions.length === 0,
    conditions,
    permitRequirement: permit.permitRequirement,
    permitValidity: permit.permitValidity,
    permitValidUntil:
      permit.effectiveExpiryDate && toIsoDate(permit.effectiveExpiryDate),
    officialRestrictions: permit.officialRestrictions,
    medicalRestrictions: permit.medical.restrictions,
  };
}

function toProgressResponse(p: PracticalProgress) {
  return {
    progressStatus: p.progressStatus,
    summaryCode: p.summaryCode,
    currentCycle: p.currentCycle,
    needsFurtherTraining: p.needsFurtherTraining,
    needsRescheduling: p.needsRescheduling,
    completedAt: p.completion?.at ?? null,
    completedByTenantUserId: p.completion?.byTenantUserId ?? null,
    latestOutcome: p.latestOutcome && {
      outcome: p.latestOutcome.outcome,
      recordedAt: p.latestOutcome.at,
    },
    nextSessionAt: p.upcoming[0]?.session.scheduledStartAt ?? null,
    currentCycleTotals: p.current,
    lifetimeTotals: p.lifetime,
  };
}

/** Per class, for the stage list (counts and codes, no feedback). */
export function toPracticalSummaryResponse(
  state: PracticalState,
  applicationVehicleClassId: string | null,
) {
  const own = state.classes.find(
    (c) => c.class.id === applicationVehicleClassId,
  );
  return {
    overall: state.overall,
    ...(own ? toProgressResponse(own.progress) : {}),
  };
}

export function toApplicationPracticalResponse(
  actor: AuthenticatedTenantUser,
  overview: PracticalOverview,
) {
  const manage = hasPermission(actor, P.PRACTICAL_TRAINING_MANAGE);
  const correct = hasPermission(actor, P.PRACTICAL_TRAINING_CORRECT);
  return {
    overall: overview.state.overall,
    totals: overview.totals,
    classes: overview.classes.map(
      ({ state, vehicleClass, readiness, reopenings }) => {
        const trainable =
          overview.applicationOpen &&
          state.class.status === 'ACTIVE' &&
          (state.applicability === 'REQUIRED' ||
            state.applicability === 'OPTIONAL');
        const completed = state.progress.completion !== null;
        return {
          applicationVehicleClassId: state.class.id,
          vehicleClass: { code: vehicleClass.code, name: vehicleClass.name },
          classStatus: state.class.status,
          stageId: state.stage?.id ?? null,
          applicability: state.applicability,
          ...toProgressResponse(state.progress),
          latestFeedback: state.progress.latestOutcome?.feedback ?? null,
          upcoming: state.progress.upcoming.map((b) => ({
            participantId: b.id,
            sessionId: b.session.id,
            status: b.session.status,
            scheduledStartAt: b.session.scheduledStartAt,
            scheduledEndAt: b.session.scheduledEndAt,
          })),
          reopenings: reopenings.map((r) => ({
            cycle: r.cycle,
            reason: r.reason,
            at: r.createdAt,
          })),
          /** Training only: says nothing about the official practical test. */
          drivingReadiness: toReadinessResponse(readiness),
          capabilities: {
            canSchedule: manage && trainable && !completed,
            canReopen: correct && trainable && completed,
          },
        };
      },
    ),
  };
}

export function toFollowUpsResponse(f: PracticalFollowUps) {
  const sessions = (items: SessionItem[]) =>
    items.map((item) => toSessionResponse(item, f.now));
  return {
    counts: {
      FURTHER_TRAINING: f.furtherTraining.total,
      NEEDS_RESCHEDULING: f.needsRescheduling.total,
      PENDING_FEEDBACK: f.pendingFeedback.total,
      OVERDUE_SESSIONS: f.overdueSessions.length,
      UNREADY_SESSIONS: f.unreadySessions.length,
    },
    furtherTraining: f.furtherTraining.items,
    needsRescheduling: f.needsRescheduling.items,
    pendingFeedback: f.pendingFeedback.items,
    overdueSessions: sessions(f.overdueSessions),
    unreadySessions: sessions(f.unreadySessions),
  };
}
