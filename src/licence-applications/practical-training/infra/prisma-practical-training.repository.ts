import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../../generated/prisma/client.js';
import { PracticalAttendanceStatus } from '../../../generated/prisma/enums.js';
import { violatedUniqueIndex } from '../../../prisma/prisma-errors.js';
import { TransactionManager } from '../../../prisma/transaction-manager.js';
import {
  duplicateEnrolment,
  requestIdReused,
  turnConflict,
  vehicleInTraining,
} from '../domain/practical-errors.js';
import type {
  AssignmentRow,
  AssignmentView,
  FollowUpClass,
  HistoryEntry,
  NewParticipant,
  NewParticipantEvent,
  NewSession,
  NewTurn,
  Page,
  ParticipantChange,
  ParticipantRow,
  PracticalTrainingRepository,
  ReopeningRow,
  RosterEntry,
  SessionChange,
  SessionCounts,
  SessionFilter,
  SessionRow,
  SessionView,
  TurnParties,
  TurnRow,
} from '../interfaces/practical-training.repository.js';

const PERSON = { select: { id: true, fullName: true } } as const;

const SESSION_ROW = {
  id: true,
  tenantId: true,
  branchId: true,
  vehicleClassId: true,
  scheduledStartAt: true,
  scheduledEndAt: true,
  actualStartAt: true,
  actualEndAt: true,
  vehicleId: true,
  capacity: true,
  location: true,
  notes: true,
  status: true,
  revision: true,
  startedByTenantUserId: true,
  startOdometerReadingId: true,
} as const satisfies Prisma.PracticalTrainingSessionSelect;

const ASSIGNMENT_ROW = {
  id: true,
  sessionId: true,
  instructorProfileId: true,
  sessionRevision: true,
  status: true,
} as const satisfies Prisma.PracticalInstructorAssignmentSelect;

const ASSIGNMENT_VIEW = {
  ...ASSIGNMENT_ROW,
  instructorProfile: { select: { tenantUser: PERSON } },
  assignedAt: true,
  assignedBy: PERSON,
  note: true,
  acceptedAt: true,
  respondedAt: true,
  responseReason: true,
  supersededAt: true,
  supersededReason: true,
} as const satisfies Prisma.PracticalInstructorAssignmentSelect;

const SESSION_VIEW = {
  ...SESSION_ROW,
  branch: { select: { id: true, name: true } },
  vehicleClass: { select: { id: true, code: true, name: true } },
  vehicle: {
    select: {
      id: true,
      registrationNumber: true,
      make: true,
      model: true,
      transmission: true,
      hasDualControls: true,
      status: true,
      currentOdometerKm: true,
    },
  },
  assignments: { where: { supersededAt: null }, select: ASSIGNMENT_VIEW },
  startOdometerReading: { select: { readingKm: true } },
  startOdometerException: true,
  endOdometerReading: { select: { readingKm: true } },
  endOdometerException: true,
  completionNotes: true,
  createdBy: PERSON,
  startedBy: PERSON,
  completedBy: PERSON,
  cancelledBy: PERSON,
  cancelledAt: true,
  cancellationReason: true,
  createdAt: true,
} as const satisfies Prisma.PracticalTrainingSessionSelect;

const PARTICIPANT_ROW = {
  id: true,
  sessionId: true,
  applicationId: true,
  applicationVehicleClassId: true,
  applicationStageId: true,
  cycle: true,
  attendanceStatus: true,
  attendanceSource: true,
  attendedAt: true,
  absenceNotes: true,
  noDrivingReason: true,
  outcome: true,
  feedback: true,
  outcomeRecordedAt: true,
  outcomeRecordedByTenantUserId: true,
  enrolmentSource: true,
  walkIn: true,
  conditional: true,
  enrolledAt: true,
  rescheduledFromParticipantId: true,
} as const satisfies Prisma.PracticalTrainingParticipantSelect;

const PARTICIPANT_PEOPLE = {
  attendanceRecordedBy: PERSON,
  outcomeRecordedBy: PERSON,
  enrolledBy: PERSON,
  cancelledAt: true,
  cancelledBy: PERSON,
  cancellationReason: true,
} as const satisfies Prisma.PracticalTrainingParticipantSelect;

const TURN_ROW = {
  id: true,
  sessionId: true,
  applicationId: true,
  participantId: true,
  customerId: true,
  instructorProfileId: true,
  vehicleId: true,
  startedAt: true,
  endedAt: true,
  durationSeconds: true,
  authorization: true,
  existingLicenceNote: true,
  notes: true,
} as const satisfies Prisma.PracticalTrainingActivitySelect;

const TURNS = {
  select: TURN_ROW,
  orderBy: [{ startedAt: 'asc' as const }, { id: 'asc' as const }],
};

const LIVE_VEHICLE_KEY = 'practical_sessions_live_vehicle_key';
const LIVE_KEY = 'practical_participants_live_key';
const REQUEST_KEY = 'practical_participants_request_key';
const TURN_REQUEST_KEY = 'practical_activities_request_key';
const OPEN_TURN_KEYS = {
  practical_activities_open_customer_key: 'APPLICANT',
  practical_activities_open_instructor_key: 'INSTRUCTOR',
  practical_activities_open_vehicle_key: 'VEHICLE',
} as const;

const EMPTY_COUNTS: SessionCounts = {
  enrolled: 0,
  pending: 0,
  attended: 0,
  absent: 0,
  cancelled: 0,
  openTurns: 0,
  pendingFeedback: 0,
};

@Injectable()
export class PrismaPracticalTrainingRepository implements PracticalTrainingRepository {
  constructor(private readonly tx: TransactionManager) {}

  // -- sessions ---------------------------------------------------------------

  async createSession(session: NewSession): Promise<string> {
    const row = await this.tx.client.practicalTrainingSession.create({
      data: session,
      select: { id: true },
    });
    return row.id;
  }

  findSession(tenantId: string, id: string): Promise<SessionRow | null> {
    return this.tx.client.practicalTrainingSession.findFirst({
      where: { tenantId, id },
      select: SESSION_ROW,
    });
  }

  findSessions(tenantId: string, ids: string[]): Promise<SessionRow[]> {
    if (ids.length === 0) return Promise.resolve([]);
    return this.tx.client.practicalTrainingSession.findMany({
      where: { tenantId, id: { in: ids } },
      select: SESSION_ROW,
    });
  }

  async updateSession(
    tenantId: string,
    id: string,
    change: SessionChange,
  ): Promise<void> {
    try {
      await this.tx.client.practicalTrainingSession.updateMany({
        where: { tenantId, id },
        data: change,
      });
    } catch (error) {
      if (violatedUniqueIndex(error, [LIVE_VEHICLE_KEY]) === LIVE_VEHICLE_KEY) {
        throw vehicleInTraining();
      }
      throw error;
    }
  }

  // -- instructor assignments -------------------------------------------------

  async currentAssignment(
    tenantId: string,
    sessionId: string,
  ): Promise<AssignmentRow | null> {
    const row = await this.tx.client.practicalInstructorAssignment.findFirst({
      where: { tenantId, sessionId, supersededAt: null },
      select: {
        ...ASSIGNMENT_ROW,
        instructorProfile: { select: { tenantUserId: true } },
      },
    });
    if (!row) return null;
    const { instructorProfile, ...rest } = row;
    return { ...rest, instructorTenantUserId: instructorProfile.tenantUserId };
  }

  async createAssignment(input: {
    tenantId: string;
    sessionId: string;
    instructorProfileId: string;
    sessionRevision: number;
    assignedByTenantUserId: string;
    note: string | null;
  }): Promise<string> {
    const row = await this.tx.client.practicalInstructorAssignment.create({
      data: input,
      select: { id: true },
    });
    return row.id;
  }

  async supersedeAssignment(
    tenantId: string,
    id: string,
    at: Date,
    reason: string,
  ): Promise<void> {
    await this.tx.client.practicalInstructorAssignment.updateMany({
      where: { tenantId, id, supersededAt: null },
      data: { supersededAt: at, supersededReason: reason },
    });
  }

  async respond(
    tenantId: string,
    id: string,
    answer: {
      status: 'ACCEPTED' | 'DECLINED' | 'WITHDRAWN';
      at: Date;
      byTenantUserId: string;
      reason: string | null;
    },
  ): Promise<void> {
    await this.tx.client.practicalInstructorAssignment.updateMany({
      where: { tenantId, id, supersededAt: null },
      data: {
        status: answer.status,
        respondedAt: answer.at,
        respondedByTenantUserId: answer.byTenantUserId,
        responseReason: answer.reason,
        ...(answer.status === 'ACCEPTED' ? { acceptedAt: answer.at } : {}),
      },
    });
  }

  async assignmentHistory(
    tenantId: string,
    sessionId: string,
  ): Promise<AssignmentView[]> {
    const rows = await this.tx.client.practicalInstructorAssignment.findMany({
      where: { tenantId, sessionId },
      select: ASSIGNMENT_VIEW,
      orderBy: [{ assignedAt: 'desc' }, { id: 'desc' }],
    });
    return rows.map(toAssignmentView);
  }

  // -- session reads ----------------------------------------------------------

  async listSessions(
    tenantId: string,
    filter: SessionFilter,
    page: Page | null,
    newestFirst = false,
  ): Promise<{ items: SessionView[]; total: number }> {
    const where = sessionWhere(tenantId, filter);
    const [rows, total] = await Promise.all([
      this.tx.client.practicalTrainingSession.findMany({
        where,
        select: SESSION_VIEW,
        orderBy: [
          { scheduledStartAt: newestFirst ? 'desc' : 'asc' },
          { id: 'asc' },
        ],
        skip: page ? (page.page - 1) * page.pageSize : 0,
        take: page ? page.pageSize : 1000,
      }),
      this.tx.client.practicalTrainingSession.count({ where }),
    ]);
    return { items: rows.map(toSessionView), total };
  }

  async sessionView(tenantId: string, id: string): Promise<SessionView | null> {
    const row = await this.tx.client.practicalTrainingSession.findFirst({
      where: { tenantId, id },
      select: SESSION_VIEW,
    });
    return row && toSessionView(row);
  }

  async sessionCounts(
    tenantId: string,
    sessionIds: string[],
  ): Promise<Map<string, SessionCounts>> {
    const counts = new Map<string, SessionCounts>(
      sessionIds.map((id) => [id, { ...EMPTY_COUNTS }]),
    );
    if (sessionIds.length === 0) return counts;
    const rows = await this.tx.client.practicalTrainingParticipant.groupBy({
      by: ['sessionId', 'attendanceStatus'],
      where: { tenantId, sessionId: { in: sessionIds } },
      _count: { _all: true },
    });
    for (const row of rows) {
      const c = counts.get(row.sessionId)!;
      const n = row._count._all;
      switch (row.attendanceStatus) {
        case PracticalAttendanceStatus.PENDING:
          c.pending += n;
          break;
        case PracticalAttendanceStatus.ATTENDED:
          c.attended += n;
          break;
        case PracticalAttendanceStatus.ABSENT:
          c.absent += n;
          break;
        case PracticalAttendanceStatus.CANCELLED:
          c.cancelled += n;
          continue;
      }
      c.enrolled += n;
    }
    // Turns per booking: open ones, and the latest end against the outcome.
    const turns = await this.tx.client.practicalTrainingActivity.findMany({
      where: { tenantId, sessionId: { in: sessionIds } },
      select: {
        sessionId: true,
        participantId: true,
        startedAt: true,
        endedAt: true,
        participant: { select: { outcomeRecordedAt: true } },
      },
    });
    const due = new Set<string>();
    for (const turn of turns) {
      const c = counts.get(turn.sessionId)!;
      if (turn.endedAt === null) {
        c.openTurns += 1;
        continue;
      }
      const assessedAt = turn.participant.outcomeRecordedAt;
      if (assessedAt !== null && turn.startedAt <= assessedAt) continue;
      if (due.has(turn.participantId)) continue;
      due.add(turn.participantId);
      c.pendingFeedback += 1;
    }
    return counts;
  }

  // -- bookings ---------------------------------------------------------------

  async createParticipant(participant: NewParticipant): Promise<string> {
    try {
      const row = await this.tx.client.practicalTrainingParticipant.create({
        data: participant,
        select: { id: true },
      });
      return row.id;
    } catch (error) {
      const index = violatedUniqueIndex(error, [LIVE_KEY, REQUEST_KEY]);
      if (index === LIVE_KEY) throw duplicateEnrolment();
      if (index === REQUEST_KEY) throw requestIdReused();
      throw error;
    }
  }

  findParticipant(
    tenantId: string,
    id: string,
  ): Promise<ParticipantRow | null> {
    return this.tx.client.practicalTrainingParticipant.findFirst({
      where: { tenantId, id },
      select: PARTICIPANT_ROW,
    });
  }

  findParticipantByRequest(
    tenantId: string,
    clientRequestId: string,
  ): Promise<ParticipantRow | null> {
    return this.tx.client.practicalTrainingParticipant.findFirst({
      where: { tenantId, clientRequestId },
      select: PARTICIPANT_ROW,
    });
  }

  sessionParticipants(
    tenantId: string,
    sessionId: string,
  ): Promise<ParticipantRow[]> {
    return this.tx.client.practicalTrainingParticipant.findMany({
      where: { tenantId, sessionId },
      select: PARTICIPANT_ROW,
      orderBy: [{ enrolledAt: 'asc' }, { id: 'asc' }],
    });
  }

  classParticipants(
    tenantId: string,
    applicationVehicleClassIds: string[],
  ): Promise<ParticipantRow[]> {
    if (applicationVehicleClassIds.length === 0) return Promise.resolve([]);
    return this.tx.client.practicalTrainingParticipant.findMany({
      where: {
        tenantId,
        applicationVehicleClassId: { in: applicationVehicleClassIds },
      },
      select: PARTICIPANT_ROW,
      orderBy: [{ enrolledAt: 'asc' }, { id: 'asc' }],
    });
  }

  async updateParticipant(
    tenantId: string,
    id: string,
    change: ParticipantChange,
    expected: PracticalAttendanceStatus,
  ): Promise<boolean> {
    const { count } =
      await this.tx.client.practicalTrainingParticipant.updateMany({
        where: { tenantId, id, attendanceStatus: expected },
        data: participantData(change),
      });
    return count === 1;
  }

  async addParticipantEvent(event: NewParticipantEvent): Promise<void> {
    await this.tx.client.practicalTrainingParticipantEvent.create({
      data: event,
      select: { id: true },
    });
  }

  async moveOutstandingToCycle(
    tenantId: string,
    applicationVehicleClassId: string,
    cycle: number,
  ): Promise<number> {
    const { count } =
      await this.tx.client.practicalTrainingParticipant.updateMany({
        where: {
          tenantId,
          applicationVehicleClassId,
          attendanceStatus: PracticalAttendanceStatus.PENDING,
          cycle: { lt: cycle },
        },
        data: { cycle },
      });
    return count;
  }

  // -- driving turns ----------------------------------------------------------

  async createTurn(turn: NewTurn): Promise<string> {
    try {
      const row = await this.tx.client.practicalTrainingActivity.create({
        data: turn,
        select: { id: true },
      });
      return row.id;
    } catch (error) {
      const index = violatedUniqueIndex(error, [
        ...Object.keys(OPEN_TURN_KEYS),
        TURN_REQUEST_KEY,
      ]);
      if (index === TURN_REQUEST_KEY) throw requestIdReused();
      if (index && index in OPEN_TURN_KEYS) {
        throw turnConflict(
          OPEN_TURN_KEYS[index as keyof typeof OPEN_TURN_KEYS],
        );
      }
      throw error;
    }
  }

  findTurn(tenantId: string, id: string): Promise<TurnRow | null> {
    return this.tx.client.practicalTrainingActivity.findFirst({
      where: { tenantId, id },
      select: TURN_ROW,
    });
  }

  findTurnByRequest(
    tenantId: string,
    clientRequestId: string,
  ): Promise<TurnRow | null> {
    return this.tx.client.practicalTrainingActivity.findFirst({
      where: { tenantId, clientRequestId },
      select: TURN_ROW,
    });
  }

  turnsOfParticipants(
    tenantId: string,
    participantIds: string[],
  ): Promise<TurnRow[]> {
    if (participantIds.length === 0) return Promise.resolve([]);
    return this.tx.client.practicalTrainingActivity.findMany({
      where: { tenantId, participantId: { in: participantIds } },
      ...TURNS,
    });
  }

  openTurnsOfSession(tenantId: string, sessionId: string): Promise<TurnRow[]> {
    return this.tx.client.practicalTrainingActivity.findMany({
      where: { tenantId, sessionId, endedAt: null },
      ...TURNS,
    });
  }

  openTurnsOf(tenantId: string, parties: TurnParties): Promise<TurnRow[]> {
    return this.tx.client.practicalTrainingActivity.findMany({
      where: { tenantId, endedAt: null, OR: anyParty(parties) },
      ...TURNS,
    });
  }

  turnsOverlapping(
    tenantId: string,
    parties: TurnParties,
    period: { startsAt: Date; endsAt: Date },
    excludeTurnId: string,
  ): Promise<TurnRow[]> {
    return this.tx.client.practicalTrainingActivity.findMany({
      where: {
        tenantId,
        id: { not: excludeTurnId },
        startedAt: { lt: period.endsAt },
        AND: [
          { OR: anyParty(parties) },
          { OR: [{ endedAt: null }, { endedAt: { gt: period.startsAt } }] },
        ],
      },
      ...TURNS,
    });
  }

  async latestTurnEnd(
    tenantId: string,
    sessionId: string,
  ): Promise<Date | null> {
    const { _max } = await this.tx.client.practicalTrainingActivity.aggregate({
      where: { tenantId, sessionId },
      _max: { endedAt: true },
    });
    return _max.endedAt;
  }

  async endTurn(
    tenantId: string,
    id: string,
    end: {
      endedAt: Date;
      durationSeconds: number;
      byTenantUserId: string;
      notes: string | null;
    },
  ): Promise<void> {
    await this.tx.client.practicalTrainingActivity.updateMany({
      where: { tenantId, id, endedAt: null },
      data: {
        endedAt: end.endedAt,
        durationSeconds: end.durationSeconds,
        endedByTenantUserId: end.byTenantUserId,
        ...(end.notes !== null ? { notes: end.notes } : {}),
      },
    });
  }

  async correctTurn(
    tenantId: string,
    id: string,
    times: { startedAt: Date; endedAt: Date; durationSeconds: number },
  ): Promise<void> {
    await this.tx.client.practicalTrainingActivity.updateMany({
      where: { tenantId, id, endedAt: { not: null } },
      data: times,
    });
  }

  async odometerCorrectedBetween(
    tenantId: string,
    vehicleId: string,
    from: Date,
    to: Date,
  ): Promise<boolean> {
    const row = await this.tx.client.vehicleOdometerReading.findFirst({
      where: {
        tenantId,
        vehicleId,
        sourceType: 'CORRECTION',
        recordedAt: { gte: from, lte: to },
      },
      select: { id: true },
    });
    return row !== null;
  }

  // -- reopenings, application side -------------------------------------------

  reopenings(
    tenantId: string,
    applicationVehicleClassIds: string[],
  ): Promise<ReopeningRow[]> {
    if (applicationVehicleClassIds.length === 0) return Promise.resolve([]);
    return this.tx.client.practicalTrainingReopening.findMany({
      where: {
        tenantId,
        applicationVehicleClassId: { in: applicationVehicleClassIds },
      },
      select: {
        applicationVehicleClassId: true,
        cycle: true,
        reason: true,
        createdAt: true,
      },
      orderBy: [{ cycle: 'asc' }],
    });
  }

  async createReopening(input: {
    tenantId: string;
    applicationId: string;
    applicationVehicleClassId: string;
    cycle: number;
    reason: string;
    actorTenantUserId: string;
  }): Promise<void> {
    await this.tx.client.practicalTrainingReopening.create({
      data: input,
      select: { id: true },
    });
  }

  async roster(tenantId: string, sessionId: string): Promise<RosterEntry[]> {
    const rows = await this.tx.client.practicalTrainingParticipant.findMany({
      where: { tenantId, sessionId },
      select: {
        ...PARTICIPANT_ROW,
        ...PARTICIPANT_PEOPLE,
        applicationVehicleClass: { select: { status: true } },
        activities: TURNS,
        application: {
          select: {
            id: true,
            applicationNumber: true,
            status: true,
            applicantSnapshot: {
              select: { nameWithInitials: true, photoFileId: true },
            },
          },
        },
      },
      orderBy: [{ enrolledAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map(
      ({ application, activities, applicationVehicleClass, ...row }) => ({
        ...row,
        classStatus: applicationVehicleClass.status,
        turns: activities,
        application: {
          id: application.id,
          applicationNumber: application.applicationNumber,
          status: application.status,
          nameWithInitials: application.applicantSnapshot!.nameWithInitials,
          photoFileId: application.applicantSnapshot!.photoFileId,
        },
      }),
    );
  }

  async history(
    tenantId: string,
    applicationId: string,
    applicationVehicleClassId: string | null,
    page: Page,
  ): Promise<{ items: HistoryEntry[]; total: number }> {
    const where = {
      tenantId,
      applicationId,
      ...(applicationVehicleClassId ? { applicationVehicleClassId } : {}),
    };
    const [rows, total] = await Promise.all([
      this.tx.client.practicalTrainingParticipant.findMany({
        where,
        select: {
          ...PARTICIPANT_ROW,
          ...PARTICIPANT_PEOPLE,
          applicationVehicleClass: {
            select: { vehicleClass: { select: { code: true, name: true } } },
          },
          session: {
            select: {
              id: true,
              status: true,
              scheduledStartAt: true,
              scheduledEndAt: true,
              actualStartAt: true,
              actualEndAt: true,
              location: true,
              vehicle: { select: { registrationNumber: true } },
              assignments: {
                where: { supersededAt: null },
                select: {
                  instructorProfile: { select: { tenantUser: PERSON } },
                },
              },
            },
          },
          activities: TURNS,
          events: {
            select: {
              id: true,
              kind: true,
              activityId: true,
              fromAttendance: true,
              toAttendance: true,
              outcome: true,
              feedback: true,
              notes: true,
              previousStartedAt: true,
              previousEndedAt: true,
              actor: PERSON,
              createdAt: true,
            },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          },
        },
        orderBy: [{ enrolledAt: 'desc' }, { id: 'desc' }],
        skip: (page.page - 1) * page.pageSize,
        take: page.pageSize,
      }),
      this.tx.client.practicalTrainingParticipant.count({ where }),
    ]);
    const items = rows.map(
      ({ session, activities, applicationVehicleClass, ...row }) => {
        const { vehicle, assignments, ...times } = session;
        return {
          ...row,
          vehicleClass: applicationVehicleClass.vehicleClass,
          session: {
            ...times,
            instructor: assignments[0]?.instructorProfile.tenantUser ?? null,
            vehicleRegistrationNumber: vehicle?.registrationNumber ?? null,
          },
          turns: activities,
        };
      },
    );
    return { items, total };
  }

  async followUpClasses(
    tenantId: string,
    branchId: string,
  ): Promise<FollowUpClass[]> {
    const rows = await this.tx.client.applicationStage.findMany({
      where: {
        tenantId,
        stageType: 'PRACTICAL_TRAINING',
        applicationVehicleClass: { status: 'ACTIVE' },
        // In training, or completed with someone's feedback still missing.
        OR: [
          { progressStatus: 'IN_PROGRESS' },
          {
            progressStatus: 'COMPLETED',
            applicationVehicleClass: {
              practicalParticipants: {
                some: {
                  attendanceStatus: 'ATTENDED',
                  outcome: null,
                  activities: { some: { endedAt: { not: null } } },
                },
              },
            },
          },
        ],
        application: {
          branchId,
          status: { in: ['DRAFT', 'ACTIVE', 'ON_HOLD'] },
        },
      },
      select: {
        applicationVehicleClass: {
          select: { id: true, vehicleClass: { select: { code: true } } },
        },
        application: {
          select: {
            id: true,
            applicationNumber: true,
            status: true,
            applicantSnapshot: { select: { nameWithInitials: true } },
          },
        },
      },
      orderBy: [{ application: { applicationNumber: 'asc' } }, { id: 'asc' }],
    });
    return rows.map(({ application, applicationVehicleClass }) => ({
      applicationVehicleClassId: applicationVehicleClass!.id,
      vehicleClassCode: applicationVehicleClass!.vehicleClass.code,
      application: {
        id: application.id,
        applicationNumber: application.applicationNumber,
        status: application.status,
        nameWithInitials: application.applicantSnapshot!.nameWithInitials,
      },
    }));
  }
}

function anyParty(parties: TurnParties) {
  return [
    { customerId: parties.customerId },
    { instructorProfileId: parties.instructorProfileId },
    { vehicleId: parties.vehicleId },
  ];
}

function toAssignmentView(
  row: Prisma.PracticalInstructorAssignmentGetPayload<{
    select: typeof ASSIGNMENT_VIEW;
  }>,
): AssignmentView {
  const { instructorProfile, ...rest } = row;
  return {
    ...rest,
    instructor: instructorProfile.tenantUser,
    instructorTenantUserId: instructorProfile.tenantUser.id,
  };
}

function toSessionView(
  row: Prisma.PracticalTrainingSessionGetPayload<{
    select: typeof SESSION_VIEW;
  }>,
): SessionView {
  const {
    assignments,
    startOdometerReading,
    startOdometerException,
    endOdometerReading,
    endOdometerException,
    ...rest
  } = row;
  return {
    ...rest,
    assignment: assignments[0] ? toAssignmentView(assignments[0]) : null,
    odometer: {
      startKm: startOdometerReading?.readingKm ?? null,
      startException: startOdometerException,
      endKm: endOdometerReading?.readingKm ?? null,
      endException: endOdometerException,
    },
  };
}

function participantData(change: ParticipantChange) {
  if ('attendance' in change) {
    const a = change.attendance;
    const attended = a.status === 'ATTENDED';
    return {
      attendanceStatus: a.status,
      attendanceSource: attended ? a.source : null,
      attendedAt: attended ? a.at : null,
      attendanceRecordedAt: a.at,
      attendanceRecordedByTenantUserId: a.byTenantUserId,
      absenceNotes: attended ? null : a.absenceNotes,
      ...(attended ? {} : { noDrivingReason: null }),
    };
  }
  if ('noDrivingReason' in change) {
    return { noDrivingReason: change.noDrivingReason };
  }
  if ('outcome' in change) {
    const o = change.outcome;
    return {
      outcome: o.outcome,
      feedback: o.feedback,
      outcomeRecordedAt: o.at,
      outcomeRecordedByTenantUserId: o.byTenantUserId,
    };
  }
  const c = change.cancellation;
  return {
    attendanceStatus: PracticalAttendanceStatus.CANCELLED,
    cancelledAt: c.at,
    cancelledByTenantUserId: c.byTenantUserId,
    cancellationReason: c.reason,
  };
}

function sessionWhere(
  tenantId: string,
  filter: SessionFilter,
): Prisma.PracticalTrainingSessionWhereInput {
  const and: Prisma.PracticalTrainingSessionWhereInput[] = [
    { tenantId, branchId: { in: filter.branchIds } },
  ];
  if (filter.from) and.push({ scheduledStartAt: { gte: filter.from } });
  if (filter.to) and.push({ scheduledStartAt: { lt: filter.to } });
  if (filter.statuses?.length) and.push({ status: { in: filter.statuses } });
  if (filter.vehicleClassId) {
    and.push({ vehicleClassId: filter.vehicleClassId });
  }
  if (filter.vehicleId) and.push({ vehicleId: filter.vehicleId });
  if (filter.instructorProfileId) {
    and.push({
      assignments: {
        some: {
          supersededAt: null,
          instructorProfileId: filter.instructorProfileId,
        },
      },
    });
  }
  if (filter.instructorTenantUserId) {
    and.push({
      assignments: {
        some: {
          supersededAt: null,
          instructorProfile: { tenantUserId: filter.instructorTenantUserId },
        },
      },
    });
  }
  if (filter.assignment === 'UNASSIGNED') {
    and.push({ assignments: { none: { supersededAt: null } } });
  } else if (filter.assignment) {
    and.push({
      assignments: { some: { supersededAt: null, status: filter.assignment } },
    });
  }
  if (filter.overdueAt) {
    const overdue: Prisma.PracticalTrainingSessionWhereInput = {
      status: 'SCHEDULED',
      scheduledEndAt: { lte: filter.overdueAt.now },
    };
    and.push(filter.overdueAt.overdue ? overdue : { NOT: overdue });
  }
  if (filter.bookableAt) {
    and.push({
      status: 'SCHEDULED',
      scheduledStartAt: { gt: filter.bookableAt },
      vehicle: { is: { status: 'ACTIVE' } },
      assignments: { some: { supersededAt: null, status: 'ACCEPTED' } },
    });
  }
  return { AND: and };
}
