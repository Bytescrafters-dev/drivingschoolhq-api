import type {
  LicenceApplicationStatus,
  PreferredLanguage,
  StageApplicability,
  TenantRole,
  TheoryAttendanceSource,
  TheoryAttendanceStatus,
  TheoryParticipantEventKind,
  TheoryTrainingOutcome,
  TenantUserBranchAccess,
  TenantUserStatus,
  TheorySessionStatus,
} from '../../../generated/prisma/enums.js';
import type { PersonRef } from '../../applications/interfaces/licence-application.repository.js';
import type { Period } from '../domain/session-rules.js';

export const THEORY_TRAINING_REPOSITORY = Symbol('THEORY_TRAINING_REPOSITORY');

/** Lean session row (transaction-safe). */
export interface SessionRow {
  id: string;
  tenantId: string;
  branchId: string;
  title: string | null;
  scheduledStartAt: Date;
  scheduledEndAt: Date;
  actualStartAt: Date | null;
  actualEndAt: Date | null;
  trainerTenantUserId: string | null;
  capacity: number | null;
  language: PreferredLanguage | null;
  location: string | null;
  notes: string | null;
  status: TheorySessionStatus;
}

export interface SessionDetails {
  title: string | null;
  scheduledStartAt: Date;
  scheduledEndAt: Date;
  capacity: number | null;
  language: PreferredLanguage | null;
  location: string | null;
  notes: string | null;
}

export interface NewSession extends SessionDetails {
  tenantId: string;
  branchId: string;
  trainerTenantUserId: string | null;
  createdByTenantUserId: string;
}

/** Fields a change may write (the service enforces the lifecycle). */
export type SessionChange = Partial<SessionDetails> & {
  trainerTenantUserId?: string | null;
  status?: TheorySessionStatus;
  actualStartAt?: Date;
  startedByTenantUserId?: string;
  actualEndAt?: Date;
  completedByTenantUserId?: string;
  cancelledAt?: Date;
  cancelledByTenantUserId?: string;
  cancellationReason?: string;
};

export interface TrainerRow {
  id: string;
  fullName: string;
  role: TenantRole;
  status: TenantUserStatus;
  branchAccess: TenantUserBranchAccess;
}

export interface SessionCounts {
  enrolled: number;
  pending: number;
  attended: number;
  absent: number;
  cancelled: number;
  pendingFeedback: number;
}

export interface SessionView extends SessionRow {
  branch: { id: string; name: string };
  trainer: PersonRef | null;
  createdBy: PersonRef;
  startedBy: PersonRef | null;
  completedBy: PersonRef | null;
  cancelledBy: PersonRef | null;
  cancelledAt: Date | null;
  cancellationReason: string | null;
  createdAt: Date;
}

export interface SessionFilter {
  /** Branches to include (already authorized by the caller). */
  branchIds: string[];
  from?: Date;
  to?: Date;
  statuses?: TheorySessionStatus[];
  /** A trainer id, or null for unassigned sessions. */
  trainerTenantUserId?: string | null;
  /** SCHEDULED sessions whose end has passed (true) / not (false). */
  overdueAt?: { now: Date; overdue: boolean };
}

/** Lean booking row (transaction-safe). */
export interface ParticipantRow {
  id: string;
  sessionId: string;
  applicationId: string;
  applicationStageId: string;
  cycle: number;
  attendanceStatus: TheoryAttendanceStatus;
  attendanceSource: TheoryAttendanceSource | null;
  attendedAt: Date | null;
  outcome: TheoryTrainingOutcome | null;
  feedback: string | null;
  outcomeRecordedAt: Date | null;
  outcomeRecordedByTenantUserId: string | null;
  walkIn: boolean;
  enrolledAt: Date;
  rescheduledFromParticipantId: string | null;
}

export interface NewParticipant {
  tenantId: string;
  sessionId: string;
  applicationId: string;
  applicationStageId: string;
  cycle: number;
  walkIn: boolean;
  enrolledByTenantUserId: string;
  rescheduledFromParticipantId: string | null;
  clientRequestId: string | null;
}

export type ParticipantChange =
  | {
      attendance: {
        status: 'ATTENDED' | 'ABSENT';
        source: TheoryAttendanceSource | null;
        at: Date;
        byTenantUserId: string;
        absenceNotes: string | null;
      };
    }
  | {
      outcome: {
        outcome: TheoryTrainingOutcome;
        feedback: string;
        at: Date;
        byTenantUserId: string;
      } | null;
    }
  | { cancellation: { at: Date; byTenantUserId: string; reason: string } };

export interface NewParticipantEvent {
  tenantId: string;
  applicationId: string;
  participantId: string;
  kind: TheoryParticipantEventKind;
  fromAttendance?: TheoryAttendanceStatus | null;
  toAttendance?: TheoryAttendanceStatus | null;
  outcome?: TheoryTrainingOutcome | null;
  feedback?: string | null;
  notes?: string | null;
  actorTenantUserId: string;
}

export interface RosterEntry extends ParticipantRow {
  application: {
    id: string;
    applicationNumber: string;
    status: LicenceApplicationStatus;
    nameWithInitials: string;
    photoFileId: string | null;
  };
  absenceNotes: string | null;
  attendanceRecordedBy: PersonRef | null;
  outcomeRecordedBy: PersonRef | null;
  enrolledBy: PersonRef;
  cancelledAt: Date | null;
  cancelledBy: PersonRef | null;
  cancellationReason: string | null;
}

export interface HistoryEntry extends ParticipantRow {
  session: {
    id: string;
    title: string | null;
    status: TheorySessionStatus;
    scheduledStartAt: Date;
    scheduledEndAt: Date;
    actualStartAt: Date | null;
    actualEndAt: Date | null;
    location: string | null;
    trainer: PersonRef | null;
  };
  absenceNotes: string | null;
  attendanceRecordedBy: PersonRef | null;
  outcomeRecordedBy: PersonRef | null;
  enrolledBy: PersonRef;
  cancelledAt: Date | null;
  cancelledBy: PersonRef | null;
  cancellationReason: string | null;
  events: {
    id: string;
    kind: TheoryParticipantEventKind;
    fromAttendance: TheoryAttendanceStatus | null;
    toAttendance: TheoryAttendanceStatus | null;
    outcome: TheoryTrainingOutcome | null;
    feedback: string | null;
    notes: string | null;
    actor: PersonRef;
    createdAt: Date;
  }[];
}

export interface FollowUpApplication {
  id: string;
  applicationNumber: string;
  status: LicenceApplicationStatus;
  nameWithInitials: string;
}

export interface PendingFeedbackEntry {
  participantId: string;
  attendedAt: Date | null;
  session: {
    id: string;
    title: string | null;
    status: TheorySessionStatus;
    scheduledStartAt: Date;
    trainer: PersonRef | null;
  };
  application: FollowUpApplication;
}

/**
 * Written-test (theory) training: branch sessions, their bookings and
 * history, and theory-training reopenings. Scoped by tenant; callers check
 * branch access and take the tenant's theory scheduling lock for writes.
 */
export interface TheoryTrainingRepository {
  /**
   * Serialises all theory scheduling writes of a tenant for the rest of the
   * transaction (overlap, capacity and lifecycle checks). Take it first.
   */
  lockScheduling(tenantId: string): Promise<void>;

  createSession(session: NewSession): Promise<string>;
  findSession(tenantId: string, id: string): Promise<SessionRow | null>;
  updateSession(
    tenantId: string,
    id: string,
    change: SessionChange,
  ): Promise<void>;
  /** Live (SCHEDULED / IN_PROGRESS) sessions overlapping the period. */
  liveSessionsOverlapping(
    tenantId: string,
    period: Period,
    filter: { trainerTenantUserId?: string; excludeSessionId?: string },
  ): Promise<SessionRow[]>;
  findSessions(tenantId: string, ids: string[]): Promise<SessionRow[]>;

  findTrainer(tenantId: string, userId: string): Promise<TrainerRow | null>;
  /** Active users with one of the roles who may work in the branch. */
  eligibleTrainers(
    tenantId: string,
    branchId: string,
    roles: TenantRole[],
  ): Promise<PersonRef[]>;

  /** Several relations: call outside transactions. */
  listSessions(
    tenantId: string,
    filter: SessionFilter,
    page: { page: number; pageSize: number } | null,
  ): Promise<{ items: SessionView[]; total: number }>;
  sessionView(tenantId: string, id: string): Promise<SessionView | null>;
  sessionCounts(
    tenantId: string,
    sessionIds: string[],
  ): Promise<Map<string, SessionCounts>>;
  /** IN_PROGRESS sessions the trainer is running. */
  runningSessionsOf(tenantId: string, trainerId: string): Promise<SessionRow[]>;

  /** DUPLICATE_ENROLMENT / REQUEST_ID_REUSED on the unique indexes. */
  createParticipant(participant: NewParticipant): Promise<string>;
  findParticipant(tenantId: string, id: string): Promise<ParticipantRow | null>;
  findParticipantByRequest(
    tenantId: string,
    clientRequestId: string,
  ): Promise<ParticipantRow | null>;
  sessionParticipants(
    tenantId: string,
    sessionId: string,
  ): Promise<ParticipantRow[]>;
  applicationParticipants(
    tenantId: string,
    applicationId: string,
  ): Promise<ParticipantRow[]>;
  /**
   * Applies the change only while the booking is in `expected` attendance
   * status (re-checked after any row lock wait); false when it no longer
   * is (e.g. a concurrent cancellation).
   */
  updateParticipant(
    tenantId: string,
    id: string,
    change: ParticipantChange,
    expected: TheoryAttendanceStatus,
  ): Promise<boolean>;
  addParticipantEvent(event: NewParticipantEvent): Promise<void>;

  /** Moves the application's outstanding bookings into a new cycle (reopen). */
  moveOutstandingToCycle(
    tenantId: string,
    applicationId: string,
    cycle: number,
  ): Promise<number>;
  /** Batched inputs for several applications' progress (follow-ups). */
  participantsOf(
    tenantId: string,
    applicationIds: string[],
  ): Promise<ParticipantRow[]>;
  reopeningCounts(
    tenantId: string,
    applicationIds: string[],
  ): Promise<Map<string, number>>;
  /** When the application's theory training was last reopened (lean). */
  latestReopeningAt(
    tenantId: string,
    applicationId: string,
  ): Promise<Date | null>;
  /** Number of reopenings (current cycle = this + 1). */
  countReopenings(tenantId: string, applicationId: string): Promise<number>;
  createReopening(input: {
    tenantId: string;
    applicationId: string;
    applicationStageId: string;
    cycle: number;
    reason: string;
    actorTenantUserId: string;
  }): Promise<void>;

  /** Open applications of the branch whose theory stage is in progress. */
  followUpApplications(
    tenantId: string,
    branchId: string,
    limit: number,
  ): Promise<(FollowUpApplication & { applicability: StageApplicability })[]>;
  /** Attended bookings without an outcome, in the branch's sessions. */
  pendingFeedback(
    tenantId: string,
    branchId: string,
    limit: number,
  ): Promise<PendingFeedbackEntry[]>;

  /** Several relations: call outside transactions. */
  roster(tenantId: string, sessionId: string): Promise<RosterEntry[]>;
  history(
    tenantId: string,
    applicationId: string,
    page: { page: number; pageSize: number },
  ): Promise<{ items: HistoryEntry[]; total: number }>;
}
