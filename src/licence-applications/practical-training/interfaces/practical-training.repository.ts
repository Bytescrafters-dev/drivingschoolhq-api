import type {
  ApplicationVehicleClassStatus,
  LicenceApplicationStatus,
  PracticalAssignmentStatus,
  PracticalAttendanceSource,
  PracticalAttendanceStatus,
  PracticalDrivingAuthorization,
  PracticalEnrolmentSource,
  PracticalParticipantEventKind,
  PracticalSessionStatus,
  PracticalTrainingOutcome,
  TransmissionType,
  VehicleStatus,
} from '../../../generated/prisma/enums.js';
import type { PersonRef } from '../../applications/interfaces/licence-application.repository.js';

export const PRACTICAL_TRAINING_REPOSITORY = Symbol(
  'PRACTICAL_TRAINING_REPOSITORY',
);

export interface Page {
  page: number;
  pageSize: number;
}

/** Lean session row (transaction-safe). */
export interface SessionRow {
  id: string;
  tenantId: string;
  branchId: string;
  vehicleClassId: string;
  scheduledStartAt: Date;
  scheduledEndAt: Date;
  actualStartAt: Date | null;
  actualEndAt: Date | null;
  vehicleId: string | null;
  capacity: number | null;
  location: string | null;
  notes: string | null;
  status: PracticalSessionStatus;
  revision: number;
  startedByTenantUserId: string | null;
  startOdometerReadingId: string | null;
}

export interface NewSession {
  tenantId: string;
  branchId: string;
  vehicleClassId: string;
  scheduledStartAt: Date;
  scheduledEndAt: Date;
  vehicleId: string | null;
  capacity: number | null;
  location: string | null;
  notes: string | null;
  createdByTenantUserId: string;
}

/** Fields a change may write (the services enforce the lifecycle). */
export type SessionChange = Partial<
  Pick<
    NewSession,
    | 'vehicleClassId'
    | 'scheduledStartAt'
    | 'scheduledEndAt'
    | 'vehicleId'
    | 'capacity'
    | 'location'
    | 'notes'
  >
> & {
  revision?: number;
  status?: PracticalSessionStatus;
  actualStartAt?: Date;
  startedByTenantUserId?: string;
  vehicleAccessId?: string | null;
  startOdometerReadingId?: string | null;
  startOdometerException?: string | null;
  actualEndAt?: Date;
  completedByTenantUserId?: string;
  endOdometerReadingId?: string | null;
  endOdometerException?: string | null;
  completionNotes?: string | null;
  cancelledAt?: Date;
  cancelledByTenantUserId?: string;
  cancellationReason?: string;
};

/** The current offer/answer of a session (transaction-safe). */
export interface AssignmentRow {
  id: string;
  sessionId: string;
  instructorProfileId: string;
  /** The staff account behind the profile: who may answer and run it. */
  instructorTenantUserId: string;
  sessionRevision: number;
  status: PracticalAssignmentStatus;
}

export interface AssignmentView extends AssignmentRow {
  instructor: PersonRef;
  assignedAt: Date;
  assignedBy: PersonRef;
  note: string | null;
  acceptedAt: Date | null;
  respondedAt: Date | null;
  responseReason: string | null;
  supersededAt: Date | null;
  supersededReason: string | null;
}

export interface SessionView extends SessionRow {
  branch: { id: string; name: string };
  vehicleClass: { id: string; code: string; name: string };
  vehicle: {
    id: string;
    registrationNumber: string;
    make: string;
    model: string;
    transmission: TransmissionType | null;
    hasDualControls: boolean;
    status: VehicleStatus;
    currentOdometerKm: number | null;
  } | null;
  /** The current assignment (null: nobody assigned). */
  assignment: AssignmentView | null;
  odometer: {
    startKm: number | null;
    startException: string | null;
    endKm: number | null;
    endException: string | null;
  };
  completionNotes: string | null;
  createdBy: PersonRef;
  startedBy: PersonRef | null;
  completedBy: PersonRef | null;
  cancelledBy: PersonRef | null;
  cancelledAt: Date | null;
  cancellationReason: string | null;
  createdAt: Date;
}

export interface SessionCounts {
  /** Every booking that isn't cancelled (what capacity counts). */
  enrolled: number;
  pending: number;
  attended: number;
  absent: number;
  cancelled: number;
  openTurns: number;
  /** Drove since they were last assessed (or never assessed). */
  pendingFeedback: number;
}

export interface SessionFilter {
  /** Branches to include (already authorized by the caller). */
  branchIds: string[];
  from?: Date;
  to?: Date;
  statuses?: PracticalSessionStatus[];
  vehicleClassId?: string;
  vehicleId?: string;
  instructorProfileId?: string;
  /** Sessions currently assigned to this staff member. */
  instructorTenantUserId?: string;
  /** Current answer; 'UNASSIGNED': nobody assigned. */
  assignment?: PracticalAssignmentStatus | 'UNASSIGNED';
  /** SCHEDULED sessions whose end has passed (true) / not (false). */
  overdueAt?: { now: Date; overdue: boolean };
  /** Accepted, with a vehicle in service, not started yet. */
  bookableAt?: Date;
}

/** Lean booking row (transaction-safe). */
export interface ParticipantRow {
  id: string;
  sessionId: string;
  applicationId: string;
  applicationVehicleClassId: string;
  applicationStageId: string;
  cycle: number;
  attendanceStatus: PracticalAttendanceStatus;
  attendanceSource: PracticalAttendanceSource | null;
  attendedAt: Date | null;
  absenceNotes: string | null;
  noDrivingReason: string | null;
  outcome: PracticalTrainingOutcome | null;
  feedback: string | null;
  outcomeRecordedAt: Date | null;
  outcomeRecordedByTenantUserId: string | null;
  enrolmentSource: PracticalEnrolmentSource;
  walkIn: boolean;
  conditional: boolean;
  enrolledAt: Date;
  rescheduledFromParticipantId: string | null;
}

export interface NewParticipant {
  tenantId: string;
  sessionId: string;
  applicationId: string;
  applicationVehicleClassId: string;
  applicationStageId: string;
  cycle: number;
  enrolmentSource: PracticalEnrolmentSource;
  walkIn: boolean;
  conditional: boolean;
  enrolledByTenantUserId: string;
  rescheduledFromParticipantId: string | null;
  clientRequestId: string | null;
}

export type ParticipantChange =
  | {
      attendance: {
        status: 'ATTENDED' | 'ABSENT';
        source: PracticalAttendanceSource | null;
        at: Date;
        byTenantUserId: string;
        absenceNotes: string | null;
      };
    }
  | { noDrivingReason: string | null }
  | {
      outcome: {
        outcome: PracticalTrainingOutcome;
        feedback: string;
        at: Date;
        byTenantUserId: string;
      };
    }
  | { cancellation: { at: Date; byTenantUserId: string; reason: string } };

export interface NewParticipantEvent {
  tenantId: string;
  applicationId: string;
  participantId: string;
  kind: PracticalParticipantEventKind;
  activityId?: string | null;
  fromAttendance?: PracticalAttendanceStatus | null;
  toAttendance?: PracticalAttendanceStatus | null;
  outcome?: PracticalTrainingOutcome | null;
  feedback?: string | null;
  notes?: string | null;
  previousStartedAt?: Date | null;
  previousEndedAt?: Date | null;
  actorTenantUserId: string;
}

/** One driving turn (transaction-safe). */
export interface TurnRow {
  id: string;
  sessionId: string;
  applicationId: string;
  participantId: string;
  customerId: string;
  instructorProfileId: string;
  vehicleId: string;
  startedAt: Date;
  endedAt: Date | null;
  durationSeconds: number | null;
  authorization: PracticalDrivingAuthorization;
  existingLicenceNote: string | null;
  notes: string | null;
}

export interface NewTurn {
  tenantId: string;
  sessionId: string;
  applicationId: string;
  participantId: string;
  customerId: string;
  instructorProfileId: string;
  vehicleId: string;
  startedAt: Date;
  startedByTenantUserId: string;
  authorization: PracticalDrivingAuthorization;
  existingLicenceNote: string | null;
  permitEntitlementId: string | null;
  notes: string | null;
  clientRequestId: string;
}

/** Who a turn occupies exclusively. */
export interface TurnParties {
  customerId: string;
  instructorProfileId: string;
  vehicleId: string;
}

export interface ReopeningRow {
  applicationVehicleClassId: string;
  cycle: number;
  reason: string;
  createdAt: Date;
}

export interface ParticipantPeople {
  attendanceRecordedBy: PersonRef | null;
  outcomeRecordedBy: PersonRef | null;
  enrolledBy: PersonRef;
  cancelledAt: Date | null;
  cancelledBy: PersonRef | null;
  cancellationReason: string | null;
}

export interface RosterEntry extends ParticipantRow, ParticipantPeople {
  application: {
    id: string;
    applicationNumber: string;
    status: LicenceApplicationStatus;
    nameWithInitials: string;
    photoFileId: string | null;
  };
  classStatus: ApplicationVehicleClassStatus;
  turns: TurnRow[];
}

export interface HistoryEntry extends ParticipantRow, ParticipantPeople {
  vehicleClass: { code: string; name: string };
  session: {
    id: string;
    status: PracticalSessionStatus;
    scheduledStartAt: Date;
    scheduledEndAt: Date;
    actualStartAt: Date | null;
    actualEndAt: Date | null;
    location: string | null;
    instructor: PersonRef | null;
    vehicleRegistrationNumber: string | null;
  };
  turns: TurnRow[];
  events: {
    id: string;
    kind: PracticalParticipantEventKind;
    activityId: string | null;
    fromAttendance: PracticalAttendanceStatus | null;
    toAttendance: PracticalAttendanceStatus | null;
    outcome: PracticalTrainingOutcome | null;
    feedback: string | null;
    notes: string | null;
    previousStartedAt: Date | null;
    previousEndedAt: Date | null;
    actor: PersonRef;
    createdAt: Date;
  }[];
}

/** A class of an open application whose practical training is under way. */
export interface FollowUpClass {
  applicationVehicleClassId: string;
  vehicleClassCode: string;
  application: {
    id: string;
    applicationNumber: string;
    status: LicenceApplicationStatus;
    nameWithInitials: string;
  };
}

/**
 * Practical training: sessions, instructor assignments, bookings, driving
 * turns and class reopenings. Scoped by tenant; callers check branch access
 * and hold the tenant's training lock for writes (closing an application or
 * changing its classes holds that application's lock instead, which every
 * booking and turn change also takes).
 */
export interface PracticalTrainingRepository {
  createSession(session: NewSession): Promise<string>;
  findSession(tenantId: string, id: string): Promise<SessionRow | null>;
  findSessions(tenantId: string, ids: string[]): Promise<SessionRow[]>;
  /** VEHICLE_IN_TRAINING when the vehicle already has a live session. */
  updateSession(
    tenantId: string,
    id: string,
    change: SessionChange,
  ): Promise<void>;

  currentAssignment(
    tenantId: string,
    sessionId: string,
  ): Promise<AssignmentRow | null>;
  createAssignment(input: {
    tenantId: string;
    sessionId: string;
    instructorProfileId: string;
    sessionRevision: number;
    assignedByTenantUserId: string;
    note: string | null;
  }): Promise<string>;
  supersedeAssignment(
    tenantId: string,
    id: string,
    at: Date,
    reason: string,
  ): Promise<void>;
  respond(
    tenantId: string,
    id: string,
    answer: {
      status: 'ACCEPTED' | 'DECLINED' | 'WITHDRAWN';
      at: Date;
      byTenantUserId: string;
      reason: string | null;
    },
  ): Promise<void>;
  /** Every offer and answer, newest first. */
  assignmentHistory(
    tenantId: string,
    sessionId: string,
  ): Promise<AssignmentView[]>;

  /** Several relations: call outside transactions. */
  listSessions(
    tenantId: string,
    filter: SessionFilter,
    page: Page | null,
    newestFirst?: boolean,
  ): Promise<{ items: SessionView[]; total: number }>;
  sessionView(tenantId: string, id: string): Promise<SessionView | null>;
  sessionCounts(
    tenantId: string,
    sessionIds: string[],
  ): Promise<Map<string, SessionCounts>>;

  /** DUPLICATE_ENROLMENT / REQUEST_ID_REUSED on the unique indexes. */
  createParticipant(participant: NewParticipant): Promise<string>;
  findParticipant(tenantId: string, id: string): Promise<ParticipantRow | null>;
  findParticipantByRequest(
    tenantId: string,
    clientRequestId: string,
  ): Promise<ParticipantRow | null>;
  /** Every booking of the session, cancelled ones included. */
  sessionParticipants(
    tenantId: string,
    sessionId: string,
  ): Promise<ParticipantRow[]>;
  /** Every booking of the requested classes. */
  classParticipants(
    tenantId: string,
    applicationVehicleClassIds: string[],
  ): Promise<ParticipantRow[]>;
  /**
   * Applies the change only while the booking is in `expected` attendance
   * status; false when it no longer is (e.g. a concurrent cancellation).
   */
  updateParticipant(
    tenantId: string,
    id: string,
    change: ParticipantChange,
    expected: PracticalAttendanceStatus,
  ): Promise<boolean>;
  addParticipantEvent(event: NewParticipantEvent): Promise<void>;
  /** Moves the class's outstanding bookings into a new cycle (reopen). */
  moveOutstandingToCycle(
    tenantId: string,
    applicationVehicleClassId: string,
    cycle: number,
  ): Promise<number>;

  /** *_DRIVING_IN_PROGRESS when someone or the vehicle is already driving. */
  createTurn(turn: NewTurn): Promise<string>;
  findTurn(tenantId: string, id: string): Promise<TurnRow | null>;
  findTurnByRequest(
    tenantId: string,
    clientRequestId: string,
  ): Promise<TurnRow | null>;
  /** By start. */
  turnsOfParticipants(
    tenantId: string,
    participantIds: string[],
  ): Promise<TurnRow[]>;
  openTurnsOfSession(tenantId: string, sessionId: string): Promise<TurnRow[]>;
  /** Open turns that already occupy any of the parties. */
  openTurnsOf(tenantId: string, parties: TurnParties): Promise<TurnRow[]>;
  /** Other turns of any of the parties overlapping the times. */
  turnsOverlapping(
    tenantId: string,
    parties: TurnParties,
    period: { startsAt: Date; endsAt: Date },
    excludeTurnId: string,
  ): Promise<TurnRow[]>;
  latestTurnEnd(tenantId: string, sessionId: string): Promise<Date | null>;
  endTurn(
    tenantId: string,
    id: string,
    end: {
      endedAt: Date;
      durationSeconds: number;
      byTenantUserId: string;
      notes: string | null;
    },
  ): Promise<void>;
  correctTurn(
    tenantId: string,
    id: string,
    times: { startedAt: Date; endedAt: Date; durationSeconds: number },
  ): Promise<void>;

  /** Whether staff corrected the vehicle's odometer in that time. */
  odometerCorrectedBetween(
    tenantId: string,
    vehicleId: string,
    from: Date,
    to: Date,
  ): Promise<boolean>;

  reopenings(
    tenantId: string,
    applicationVehicleClassIds: string[],
  ): Promise<ReopeningRow[]>;
  createReopening(input: {
    tenantId: string;
    applicationId: string;
    applicationVehicleClassId: string;
    cycle: number;
    reason: string;
    actorTenantUserId: string;
  }): Promise<void>;

  /** Several relations: call outside transactions. */
  roster(tenantId: string, sessionId: string): Promise<RosterEntry[]>;
  history(
    tenantId: string,
    applicationId: string,
    applicationVehicleClassId: string | null,
    page: Page,
  ): Promise<{ items: HistoryEntry[]; total: number }>;
  /** Requested classes of open applications in the branch, in progress. */
  followUpClasses(tenantId: string, branchId: string): Promise<FollowUpClass[]>;
}
