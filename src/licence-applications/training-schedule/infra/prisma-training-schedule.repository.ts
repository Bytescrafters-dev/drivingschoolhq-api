import { Injectable } from '@nestjs/common';
import { TransactionManager } from '../../../prisma/transaction-manager.js';
import type { Period } from '../domain/training-period.js';
import type {
  TrainingScheduleRepository,
  TrainingWindow,
} from '../interfaces/training-schedule.repository.js';

const WINDOW = {
  id: true,
  branchId: true,
  status: true,
  scheduledStartAt: true,
  scheduledEndAt: true,
} as const;

/** Live sessions that can overlap: a running one may overrun its end. */
function touching(period: Period) {
  return {
    scheduledStartAt: { lt: period.endsAt },
    OR: [
      {
        status: 'SCHEDULED' as const,
        scheduledEndAt: { gt: period.startsAt },
      },
      { status: 'IN_PROGRESS' as const },
    ],
  };
}

@Injectable()
export class PrismaTrainingScheduleRepository implements TrainingScheduleRepository {
  constructor(private readonly tx: TransactionManager) {}

  async lock(tenantId: string): Promise<void> {
    await this.tx.client.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtext(${`training:${tenantId}`}))`;
  }

  async instructorWindows(
    tenantId: string,
    tenantUserId: string,
    period: Period,
  ): Promise<TrainingWindow[]> {
    const theory = await this.tx.client.theoryTrainingSession.findMany({
      where: {
        tenantId,
        trainerTenantUserId: tenantUserId,
        ...touching(period),
      },
      select: WINDOW,
    });
    const practical = await this.tx.client.practicalTrainingSession.findMany({
      where: {
        tenantId,
        ...touching(period),
        assignments: {
          some: {
            supersededAt: null,
            status: { in: ['PENDING_ACCEPTANCE', 'ACCEPTED'] },
            instructorProfile: { tenantUserId },
          },
        },
      },
      select: { ...WINDOW, vehicleClass: { select: { code: true } } },
    });
    return merged(theory, practical);
  }

  async applicantWindows(
    tenantId: string,
    customerId: string,
    period: Period,
  ): Promise<TrainingWindow[]> {
    const participants = {
      some: {
        application: { customerId },
        attendanceStatus: { in: ['PENDING' as const, 'ATTENDED' as const] },
      },
    };
    const theory = await this.tx.client.theoryTrainingSession.findMany({
      where: { tenantId, ...touching(period), participants },
      select: WINDOW,
    });
    const practical = await this.tx.client.practicalTrainingSession.findMany({
      where: { tenantId, ...touching(period), participants },
      select: { ...WINDOW, vehicleClass: { select: { code: true } } },
    });
    return merged(theory, practical);
  }

  openTurnOfInstructor(
    tenantId: string,
    tenantUserId: string,
  ): Promise<{ sessionId: string } | null> {
    return this.tx.client.practicalTrainingActivity.findFirst({
      where: { tenantId, endedAt: null, instructorProfile: { tenantUserId } },
      select: { sessionId: true },
    });
  }

  async runningTheoryOf(
    tenantId: string,
    tenantUserId: string,
  ): Promise<{ sessionId: string } | null> {
    const row = await this.tx.client.theoryTrainingSession.findFirst({
      where: {
        tenantId,
        trainerTenantUserId: tenantUserId,
        status: 'IN_PROGRESS',
      },
      select: { id: true },
    });
    return row && { sessionId: row.id };
  }
}

interface Row {
  id: string;
  branchId: string;
  status: string;
  scheduledStartAt: Date;
  scheduledEndAt: Date;
}

function merged(
  theory: Row[],
  practical: (Row & { vehicleClass: { code: string } })[],
): TrainingWindow[] {
  const window = (
    type: TrainingWindow['type'],
    row: Row,
    vehicleClassCode: string | null,
  ): TrainingWindow => ({
    type,
    sessionId: row.id,
    branchId: row.branchId,
    vehicleClassCode,
    status: row.status as TrainingWindow['status'],
    scheduledStartAt: row.scheduledStartAt,
    scheduledEndAt: row.scheduledEndAt,
  });
  return [
    ...theory.map((r) => window('THEORY', r, null)),
    ...practical.map((r) => window('PRACTICAL', r, r.vehicleClass.code)),
  ].sort(
    (a, b) =>
      a.scheduledStartAt.getTime() - b.scheduledStartAt.getTime() ||
      (a.sessionId < b.sessionId ? -1 : 1),
  );
}
