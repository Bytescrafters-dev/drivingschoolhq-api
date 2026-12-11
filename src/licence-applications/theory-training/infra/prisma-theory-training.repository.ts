import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../../generated/prisma/client.js';
import {
  type StageApplicability,
  type TenantRole,
  TenantUserBranchAccess,
  TenantUserStatus,
  TheoryAttendanceStatus,
} from '../../../generated/prisma/enums.js';
import { AppError } from '../../../common/errors/app-error.js';
import { violatedUniqueIndex } from '../../../prisma/prisma-errors.js';
import { TransactionManager } from '../../../prisma/transaction-manager.js';
import {
  duplicateEnrolment,
  LIVE_SESSION_STATUSES,
  type Period,
} from '../domain/session-rules.js';
import type {
  FollowUpApplication,
  HistoryEntry,
  NewParticipant,
  NewParticipantEvent,
  NewSession,
  ParticipantChange,
  ParticipantRow,
  PendingFeedbackEntry,
  RosterEntry,
  SessionChange,
  SessionCounts,
  SessionFilter,
  SessionRow,
  SessionView,
  TheoryTrainingRepository,
  TrainerRow,
} from '../interfaces/theory-training.repository.js';

const PERSON = { select: { id: true, fullName: true } } as const;

const SESSION_ROW = {
  id: true,
  tenantId: true,
  branchId: true,
  title: true,
  scheduledStartAt: true,
  scheduledEndAt: true,
  actualStartAt: true,
  actualEndAt: true,
  trainerTenantUserId: true,
  capacity: true,
  language: true,
  location: true,
  notes: true,
  status: true,
} as const satisfies Prisma.TheoryTrainingSessionSelect;

const SESSION_VIEW = {
  ...SESSION_ROW,
  branch: { select: { id: true, name: true } },
  trainer: PERSON,
  createdBy: PERSON,
  startedBy: PERSON,
  completedBy: PERSON,
  cancelledBy: PERSON,
  cancelledAt: true,
  cancellationReason: true,
  createdAt: true,
} as const satisfies Prisma.TheoryTrainingSessionSelect;

const LIVE_KEY = 'theory_participants_live_key';
const REQUEST_KEY = 'theory_participants_request_key';

const PARTICIPANT_ROW = {
  id: true,
  sessionId: true,
  applicationId: true,
  applicationStageId: true,
  cycle: true,
  attendanceStatus: true,
  attendanceSource: true,
  attendedAt: true,
  outcome: true,
  feedback: true,
  outcomeRecordedAt: true,
  outcomeRecordedByTenantUserId: true,
  walkIn: true,
  enrolledAt: true,
  rescheduledFromParticipantId: true,
} as const satisfies Prisma.TheoryTrainingParticipantSelect;

const PARTICIPANT_ACTORS = {
  absenceNotes: true,
  attendanceRecordedBy: PERSON,
  outcomeRecordedBy: PERSON,
  enrolledBy: PERSON,
  cancelledAt: true,
  cancelledBy: PERSON,
  cancellationReason: true,
} as const satisfies Prisma.TheoryTrainingParticipantSelect;

const EMPTY_COUNTS: SessionCounts = {
  enrolled: 0,
  pending: 0,
  attended: 0,
  absent: 0,
  cancelled: 0,
  pendingFeedback: 0,
};

@Injectable()
export class PrismaTheoryTrainingRepository implements TheoryTrainingRepository {
  constructor(private readonly tx: TransactionManager) {}

  async lockScheduling(tenantId: string): Promise<void> {
    await this.tx.client.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtext(${`theory:${tenantId}`}))`;
  }

  async createSession(session: NewSession): Promise<string> {
    const row = await this.tx.client.theoryTrainingSession.create({
      data: session,
      select: { id: true },
    });
    return row.id;
  }

  findSession(tenantId: string, id: string): Promise<SessionRow | null> {
    return this.tx.client.theoryTrainingSession.findFirst({
      where: { tenantId, id },
      select: SESSION_ROW,
    });
  }

  async updateSession(
    tenantId: string,
    id: string,
    change: SessionChange,
  ): Promise<void> {
    await this.tx.client.theoryTrainingSession.update({
      where: { tenantId_id: { tenantId, id } },
      data: change,
      select: { id: true },
    });
  }

  liveSessionsOverlapping(
    tenantId: string,
    period: Period,
    filter: { trainerTenantUserId?: string; excludeSessionId?: string },
  ): Promise<SessionRow[]> {
    return this.tx.client.theoryTrainingSession.findMany({
      where: {
        tenantId,
        status: { in: [...LIVE_SESSION_STATUSES] },
        scheduledStartAt: { lt: period.endsAt },
        scheduledEndAt: { gt: period.startsAt },
        ...(filter.trainerTenantUserId
          ? { trainerTenantUserId: filter.trainerTenantUserId }
          : {}),
        ...(filter.excludeSessionId
          ? { id: { not: filter.excludeSessionId } }
          : {}),
      },
      select: SESSION_ROW,
      orderBy: [{ scheduledStartAt: 'asc' }, { id: 'asc' }],
    });
  }

  findSessions(tenantId: string, ids: string[]): Promise<SessionRow[]> {
    if (ids.length === 0) return Promise.resolve([]);
    return this.tx.client.theoryTrainingSession.findMany({
      where: { tenantId, id: { in: ids } },
      select: SESSION_ROW,
    });
  }

  findTrainer(tenantId: string, userId: string): Promise<TrainerRow | null> {
    return this.tx.client.tenantUser.findFirst({
      where: { tenantId, id: userId },
      select: {
        id: true,
        fullName: true,
        role: true,
        status: true,
        branchAccess: true,
      },
    });
  }

  eligibleTrainers(
    tenantId: string,
    branchId: string,
    roles: TenantRole[],
  ): Promise<{ id: string; fullName: string }[]> {
    return this.tx.client.tenantUser.findMany({
      where: {
        tenantId,
        status: TenantUserStatus.ACTIVE,
        role: { in: roles },
        OR: [
          { branchAccess: TenantUserBranchAccess.ALL },
          { branchAssignments: { some: { branchId } } },
        ],
      },
      select: { id: true, fullName: true },
      orderBy: [{ fullName: 'asc' }, { id: 'asc' }],
    });
  }

  async listSessions(
    tenantId: string,
    filter: SessionFilter,
    page: { page: number; pageSize: number } | null,
  ): Promise<{ items: SessionView[]; total: number }> {
    const where = sessionWhere(tenantId, filter);
    const [items, total] = await Promise.all([
      this.tx.client.theoryTrainingSession.findMany({
        where,
        select: SESSION_VIEW,
        orderBy: [{ scheduledStartAt: 'asc' }, { id: 'asc' }],
        skip: page ? (page.page - 1) * page.pageSize : 0,
        take: page ? page.pageSize : 1000,
      }),
      this.tx.client.theoryTrainingSession.count({ where }),
    ]);
    return { items, total };
  }

  sessionView(tenantId: string, id: string): Promise<SessionView | null> {
    return this.tx.client.theoryTrainingSession.findFirst({
      where: { tenantId, id },
      select: SESSION_VIEW,
    });
  }

  async sessionCounts(
    tenantId: string,
    sessionIds: string[],
  ): Promise<Map<string, SessionCounts>> {
    const counts = new Map<string, SessionCounts>(
      sessionIds.map((id) => [id, { ...EMPTY_COUNTS }]),
    );
    if (sessionIds.length === 0) return counts;
    const rows = await this.tx.client.theoryTrainingParticipant.groupBy({
      by: ['sessionId', 'attendanceStatus'],
      where: { tenantId, sessionId: { in: sessionIds } },
      _count: { _all: true },
    });
    for (const row of rows) {
      const c = counts.get(row.sessionId)!;
      const n = row._count._all;
      if (row.attendanceStatus === TheoryAttendanceStatus.PENDING)
        c.pending += n;
      if (row.attendanceStatus === TheoryAttendanceStatus.ATTENDED)
        c.attended += n;
      if (row.attendanceStatus === TheoryAttendanceStatus.ABSENT) c.absent += n;
      if (row.attendanceStatus === TheoryAttendanceStatus.CANCELLED) {
        c.cancelled += n;
      } else {
        c.enrolled += n;
      }
    }
    const feedback = await this.tx.client.theoryTrainingParticipant.groupBy({
      by: ['sessionId'],
      where: {
        tenantId,
        sessionId: { in: sessionIds },
        attendanceStatus: TheoryAttendanceStatus.ATTENDED,
        outcome: null,
      },
      _count: { _all: true },
    });
    for (const row of feedback) {
      counts.get(row.sessionId)!.pendingFeedback = row._count._all;
    }
    return counts;
  }

  runningSessionsOf(
    tenantId: string,
    trainerId: string,
  ): Promise<SessionRow[]> {
    return this.tx.client.theoryTrainingSession.findMany({
      where: {
        tenantId,
        trainerTenantUserId: trainerId,
        status: 'IN_PROGRESS',
      },
      select: SESSION_ROW,
    });
  }

  async createParticipant(participant: NewParticipant): Promise<string> {
    try {
      const row = await this.tx.client.theoryTrainingParticipant.create({
        data: participant,
        select: { id: true },
      });
      return row.id;
    } catch (error) {
      const index = violatedUniqueIndex(error, [LIVE_KEY, REQUEST_KEY]);
      if (index === LIVE_KEY) throw duplicateEnrolment();
      if (index === REQUEST_KEY) {
        throw new AppError(
          'CONFLICT',
          'REQUEST_ID_REUSED',
          'This request id was already used for a different request',
        );
      }
      throw error;
    }
  }

  findParticipant(
    tenantId: string,
    id: string,
  ): Promise<ParticipantRow | null> {
    return this.tx.client.theoryTrainingParticipant.findFirst({
      where: { tenantId, id },
      select: PARTICIPANT_ROW,
    });
  }

  findParticipantByRequest(
    tenantId: string,
    clientRequestId: string,
  ): Promise<ParticipantRow | null> {
    return this.tx.client.theoryTrainingParticipant.findFirst({
      where: { tenantId, clientRequestId },
      select: PARTICIPANT_ROW,
    });
  }

  sessionParticipants(
    tenantId: string,
    sessionId: string,
  ): Promise<ParticipantRow[]> {
    return this.tx.client.theoryTrainingParticipant.findMany({
      where: { tenantId, sessionId },
      select: PARTICIPANT_ROW,
      orderBy: [{ enrolledAt: 'asc' }, { id: 'asc' }],
    });
  }

  applicationParticipants(
    tenantId: string,
    applicationId: string,
  ): Promise<ParticipantRow[]> {
    return this.tx.client.theoryTrainingParticipant.findMany({
      where: { tenantId, applicationId },
      select: PARTICIPANT_ROW,
      orderBy: [{ enrolledAt: 'asc' }, { id: 'asc' }],
    });
  }

  async updateParticipant(
    tenantId: string,
    id: string,
    change: ParticipantChange,
    expected: TheoryAttendanceStatus,
  ): Promise<boolean> {
    const { count } = await this.tx.client.theoryTrainingParticipant.updateMany(
      {
        where: { tenantId, id, attendanceStatus: expected },
        data: participantData(change),
      },
    );
    return count === 1;
  }

  async addParticipantEvent(event: NewParticipantEvent): Promise<void> {
    await this.tx.client.theoryTrainingParticipantEvent.create({
      data: event,
      select: { id: true },
    });
  }

  async moveOutstandingToCycle(
    tenantId: string,
    applicationId: string,
    cycle: number,
  ): Promise<number> {
    const { count } = await this.tx.client.theoryTrainingParticipant.updateMany(
      {
        where: {
          tenantId,
          applicationId,
          attendanceStatus: TheoryAttendanceStatus.PENDING,
          cycle: { lt: cycle },
        },
        data: { cycle },
      },
    );
    return count;
  }

  participantsOf(
    tenantId: string,
    applicationIds: string[],
  ): Promise<ParticipantRow[]> {
    if (applicationIds.length === 0) return Promise.resolve([]);
    return this.tx.client.theoryTrainingParticipant.findMany({
      where: { tenantId, applicationId: { in: applicationIds } },
      select: PARTICIPANT_ROW,
      orderBy: [{ enrolledAt: 'asc' }, { id: 'asc' }],
    });
  }

  async reopeningCounts(
    tenantId: string,
    applicationIds: string[],
  ): Promise<Map<string, number>> {
    const rows =
      applicationIds.length === 0
        ? []
        : await this.tx.client.theoryTrainingReopening.groupBy({
            by: ['applicationId'],
            where: { tenantId, applicationId: { in: applicationIds } },
            _count: { _all: true },
          });
    return new Map(rows.map((r) => [r.applicationId, r._count._all]));
  }

  async latestReopeningAt(
    tenantId: string,
    applicationId: string,
  ): Promise<Date | null> {
    const row = await this.tx.client.theoryTrainingReopening.findFirst({
      where: { tenantId, applicationId },
      select: { createdAt: true },
      orderBy: { createdAt: 'desc' },
    });
    return row?.createdAt ?? null;
  }

  countReopenings(tenantId: string, applicationId: string): Promise<number> {
    return this.tx.client.theoryTrainingReopening.count({
      where: { tenantId, applicationId },
    });
  }

  async createReopening(input: {
    tenantId: string;
    applicationId: string;
    applicationStageId: string;
    cycle: number;
    reason: string;
    actorTenantUserId: string;
  }): Promise<void> {
    await this.tx.client.theoryTrainingReopening.create({
      data: input,
      select: { id: true },
    });
  }

  async followUpApplications(
    tenantId: string,
    branchId: string,
    limit: number,
  ): Promise<(FollowUpApplication & { applicability: StageApplicability })[]> {
    const rows = await this.tx.client.licenceApplication.findMany({
      where: {
        tenantId,
        branchId,
        status: { in: ['DRAFT', 'ACTIVE', 'ON_HOLD'] },
        stages: {
          some: { stageType: 'THEORY_TRAINING', progressStatus: 'IN_PROGRESS' },
        },
      },
      select: {
        id: true,
        applicationNumber: true,
        status: true,
        applicantSnapshot: { select: { nameWithInitials: true } },
        stages: {
          where: { stageType: 'THEORY_TRAINING' },
          select: {
            configuredApplicability: true,
            resolvedApplicability: true,
          },
        },
      },
      orderBy: [{ applicationNumber: 'asc' }],
      take: limit,
    });
    return rows.map((r) => ({
      id: r.id,
      applicationNumber: r.applicationNumber,
      status: r.status,
      nameWithInitials: r.applicantSnapshot!.nameWithInitials,
      applicability:
        r.stages[0]!.resolvedApplicability ??
        r.stages[0]!.configuredApplicability,
    }));
  }

  async pendingFeedback(
    tenantId: string,
    branchId: string,
    limit: number,
  ): Promise<PendingFeedbackEntry[]> {
    const rows = await this.tx.client.theoryTrainingParticipant.findMany({
      where: {
        tenantId,
        attendanceStatus: TheoryAttendanceStatus.ATTENDED,
        outcome: null,
        session: { branchId },
      },
      select: {
        id: true,
        attendedAt: true,
        session: {
          select: {
            id: true,
            title: true,
            status: true,
            scheduledStartAt: true,
            trainer: PERSON,
          },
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
      orderBy: [{ attendedAt: 'asc' }, { id: 'asc' }],
      take: limit,
    });
    return rows.map((r) => ({
      participantId: r.id,
      attendedAt: r.attendedAt,
      session: r.session,
      application: {
        id: r.application.id,
        applicationNumber: r.application.applicationNumber,
        status: r.application.status,
        nameWithInitials: r.application.applicantSnapshot!.nameWithInitials,
      },
    }));
  }

  async roster(tenantId: string, sessionId: string): Promise<RosterEntry[]> {
    const rows = await this.tx.client.theoryTrainingParticipant.findMany({
      where: { tenantId, sessionId },
      select: {
        ...PARTICIPANT_ROW,
        ...PARTICIPANT_ACTORS,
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
    return rows.map(({ application, ...row }) => ({
      ...row,
      application: {
        id: application.id,
        applicationNumber: application.applicationNumber,
        status: application.status,
        nameWithInitials: application.applicantSnapshot!.nameWithInitials,
        photoFileId: application.applicantSnapshot!.photoFileId,
      },
    }));
  }

  async history(
    tenantId: string,
    applicationId: string,
    page: { page: number; pageSize: number },
  ): Promise<{ items: HistoryEntry[]; total: number }> {
    const where = { tenantId, applicationId };
    const [items, total] = await Promise.all([
      this.tx.client.theoryTrainingParticipant.findMany({
        where,
        select: {
          ...PARTICIPANT_ROW,
          ...PARTICIPANT_ACTORS,
          session: {
            select: {
              id: true,
              title: true,
              status: true,
              scheduledStartAt: true,
              scheduledEndAt: true,
              actualStartAt: true,
              actualEndAt: true,
              location: true,
              trainer: PERSON,
            },
          },
          events: {
            select: {
              id: true,
              kind: true,
              fromAttendance: true,
              toAttendance: true,
              outcome: true,
              feedback: true,
              notes: true,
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
      this.tx.client.theoryTrainingParticipant.count({ where }),
    ]);
    return { items, total };
  }
}

function participantData(change: ParticipantChange) {
  if ('attendance' in change) {
    const a = change.attendance;
    return {
      attendanceStatus: a.status,
      attendanceSource: a.status === 'ATTENDED' ? a.source : null,
      attendedAt: a.status === 'ATTENDED' ? a.at : null,
      attendanceRecordedAt: a.at,
      attendanceRecordedByTenantUserId: a.byTenantUserId,
      absenceNotes: a.status === 'ABSENT' ? a.absenceNotes : null,
      // A participant who didn't attend can't keep an outcome.
      ...(a.status === 'ABSENT'
        ? {
            outcome: null,
            feedback: null,
            outcomeRecordedAt: null,
            outcomeRecordedByTenantUserId: null,
          }
        : {}),
    };
  }
  if ('outcome' in change) {
    const o = change.outcome;
    return {
      outcome: o?.outcome ?? null,
      feedback: o?.feedback ?? null,
      outcomeRecordedAt: o?.at ?? null,
      outcomeRecordedByTenantUserId: o?.byTenantUserId ?? null,
    };
  }
  const c = change.cancellation;
  return {
    attendanceStatus: TheoryAttendanceStatus.CANCELLED,
    cancelledAt: c.at,
    cancelledByTenantUserId: c.byTenantUserId,
    cancellationReason: c.reason,
  };
}

function sessionWhere(
  tenantId: string,
  filter: SessionFilter,
): Prisma.TheoryTrainingSessionWhereInput {
  const and: Prisma.TheoryTrainingSessionWhereInput[] = [
    { tenantId, branchId: { in: filter.branchIds } },
  ];
  if (filter.from) and.push({ scheduledStartAt: { gte: filter.from } });
  if (filter.to) and.push({ scheduledStartAt: { lt: filter.to } });
  if (filter.statuses?.length) and.push({ status: { in: filter.statuses } });
  if (filter.trainerTenantUserId !== undefined) {
    and.push({ trainerTenantUserId: filter.trainerTenantUserId });
  }
  if (filter.overdueAt) {
    and.push(
      filter.overdueAt.overdue
        ? {
            status: 'SCHEDULED',
            scheduledEndAt: { lte: filter.overdueAt.now },
          }
        : {
            NOT: {
              status: 'SCHEDULED',
              scheduledEndAt: { lte: filter.overdueAt.now },
            },
          },
    );
  }
  return { AND: and };
}
