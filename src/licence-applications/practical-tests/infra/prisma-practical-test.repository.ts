import { Injectable } from '@nestjs/common';
import { AppError } from '../../../common/errors/app-error.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import { violatedUniqueIndex } from '../../../prisma/prisma-errors.js';
import { TransactionManager } from '../../../prisma/transaction-manager.js';
import { centsOf, formatLkr } from '../../finances/domain/money.js';
import type {
  AttemptChange,
  AttemptFilter,
  AttemptRow,
  AttemptView,
  NewAttempt,
  NewAttemptEvent,
  PracticalTestRepository,
  UnscheduledClass,
  WorkspaceApplication,
  WorkspaceAttempt,
} from '../interfaces/practical-test.repository.js';

const UNRESOLVED_KEY = 'practical_test_attempts_unresolved_key';
const REQUEST_KEY = 'practical_test_attempts_request_key';
const PERSON = { select: { id: true, fullName: true } } as const;
const OPEN = ['DRAFT', 'ACTIVE', 'ON_HOLD'] as const;

const ROW = {
  id: true,
  applicationId: true,
  applicationVehicleClassId: true,
  applicationStageId: true,
  appointmentNumber: true,
  scheduledDate: true,
  scheduledAt: true,
  reportingTime: true,
  location: true,
  examinerName: true,
  examReference: true,
  appointmentNotes: true,
  status: true,
  attendance: true,
  checkedInAt: true,
  checkedInByTenantUserId: true,
  actualTestDate: true,
  outcomeRecordedAt: true,
  outcomeRecordedByTenantUserId: true,
  absenceNotes: true,
  notConductedReason: true,
  result: true,
  resultReference: true,
  resultNotes: true,
  resultRecordedAt: true,
  resultRecordedByTenantUserId: true,
  vehicleSource: true,
  vehicleId: true,
  vehicleRegistration: true,
  vehicleNotes: true,
  vehicleConfirmedAt: true,
  reviewReason: true,
  reviewNotes: true,
  reviewRaisedAt: true,
  rescheduledFromAttemptId: true,
  cancelledAt: true,
  cancellationReason: true,
  lastCorrectedAt: true,
  version: true,
  clientRequestId: true,
} as const satisfies Prisma.PracticalTestAttemptSelect;

const APPLICATION = {
  select: {
    id: true,
    applicationNumber: true,
    status: true,
    applicantSnapshot: {
      select: { nameWithInitials: true, photoFileId: true },
    },
  },
} as const;

type ApplicationSelect = {
  id: string;
  applicationNumber: string;
  status: WorkspaceApplication['status'];
  applicantSnapshot: {
    nameWithInitials: string;
    photoFileId: string | null;
  } | null;
};

const CLASS_CODE = {
  select: { vehicleClass: { select: { code: true } } },
} as const;

@Injectable()
export class PrismaPracticalTestRepository implements PracticalTestRepository {
  constructor(private readonly tx: TransactionManager) {}

  async create(attempt: NewAttempt): Promise<string> {
    const { vehicle, ...rest } = attempt;
    try {
      const row = await this.tx.client.practicalTestAttempt.create({
        data: { ...rest, ...vehicle, status: 'SCHEDULED' },
        select: { id: true },
      });
      return row.id;
    } catch (error) {
      const index = violatedUniqueIndex(error, [UNRESOLVED_KEY, REQUEST_KEY]);
      if (index === UNRESOLVED_KEY) throw unresolvedExists();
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

  find(tenantId: string, id: string): Promise<AttemptRow | null> {
    return this.tx.client.practicalTestAttempt.findFirst({
      where: { tenantId, id },
      select: ROW,
    });
  }

  findByRequest(
    tenantId: string,
    clientRequestId: string,
  ): Promise<AttemptRow[]> {
    return this.tx.client.practicalTestAttempt.findMany({
      where: { tenantId, clientRequestId },
      select: ROW,
      orderBy: { id: 'asc' },
    });
  }

  listFor(tenantId: string, applicationId: string): Promise<AttemptRow[]> {
    return this.tx.client.practicalTestAttempt.findMany({
      where: { tenantId, applicationId },
      select: ROW,
      orderBy: [
        { applicationVehicleClassId: 'asc' },
        { appointmentNumber: 'asc' },
      ],
    });
  }

  async nextNumber(
    tenantId: string,
    applicationVehicleClassId: string,
  ): Promise<number> {
    const last = await this.tx.client.practicalTestAttempt.findFirst({
      where: { tenantId, applicationVehicleClassId },
      select: { appointmentNumber: true },
      orderBy: { appointmentNumber: 'desc' },
    });
    return (last?.appointmentNumber ?? 0) + 1;
  }

  async update(
    tenantId: string,
    applicationId: string,
    id: string,
    change: AttemptChange,
    expectedVersion: number,
  ): Promise<boolean> {
    try {
      const { count } = await this.tx.client.practicalTestAttempt.updateMany({
        where: { tenantId, applicationId, id, version: expectedVersion },
        data: { ...change, version: { increment: 1 } },
      });
      return count === 1;
    } catch (error) {
      if (violatedUniqueIndex(error, [UNRESOLVED_KEY]) === UNRESOLVED_KEY) {
        throw unresolvedExists();
      }
      throw error;
    }
  }

  async addEvent(event: NewAttemptEvent): Promise<void> {
    const { previous, next, ...rest } = event;
    await this.tx.client.practicalTestAttemptEvent.create({
      data: {
        ...rest,
        ...(previous ? { previous: previous as Prisma.InputJsonValue } : {}),
        ...(next ? { next: next as Prisma.InputJsonValue } : {}),
      },
      select: { id: true },
    });
  }

  async lastWithdrawals(
    tenantId: string,
    applicationId: string,
  ): Promise<Map<string, Date>> {
    const lines = await this.tx.client.applicationClassAmendmentLine.findMany({
      where: { tenantId, applicationId, action: 'WITHDRAW' },
      select: { amendmentId: true, applicationVehicleClassId: true },
    });
    if (lines.length === 0) return new Map();
    const amendments = await this.tx.client.applicationClassAmendment.findMany({
      where: {
        tenantId,
        applicationId,
        id: { in: [...new Set(lines.map((l) => l.amendmentId))] },
      },
      select: { id: true, createdAt: true },
    });
    const at = new Map(amendments.map((a) => [a.id, a.createdAt]));
    const result = new Map<string, Date>();
    for (const line of lines) {
      const when = at.get(line.amendmentId);
      if (!when) continue;
      const known = result.get(line.applicationVehicleClassId);
      if (!known || when > known) {
        result.set(line.applicationVehicleClassId, when);
      }
    }
    return result;
  }

  async views(
    tenantId: string,
    applicationId: string,
    page: { page: number; pageSize: number },
  ): Promise<{ items: AttemptView[]; total: number }> {
    const where = { tenantId, applicationId };
    const [rows, total] = await Promise.all([
      this.tx.client.practicalTestAttempt.findMany({
        where,
        select: VIEW,
        orderBy: [{ scheduledAt: 'desc' }, { id: 'desc' }],
        skip: (page.page - 1) * page.pageSize,
        take: page.pageSize,
      }),
      this.tx.client.practicalTestAttempt.count({ where }),
    ]);
    return { items: rows.map(toView), total };
  }

  async view(tenantId: string, id: string): Promise<AttemptView | null> {
    const row = await this.tx.client.practicalTestAttempt.findFirst({
      where: { tenantId, id },
      select: VIEW,
    });
    return row ? toView(row) : null;
  }

  async branchAttempts(
    tenantId: string,
    branchId: string,
    filter: AttemptFilter,
    limit: number,
  ): Promise<WorkspaceAttempt[]> {
    const and: Prisma.PracticalTestAttemptWhereInput[] = [
      {
        tenantId,
        application: {
          is: {
            branchId,
            ...(filter.openApplicationsOnly
              ? { status: { in: [...OPEN] } }
              : {}),
          },
        },
      },
    ];
    if (filter.from || filter.to) {
      and.push({
        scheduledDate: {
          ...(filter.from ? { gte: filter.from } : {}),
          ...(filter.to ? { lte: filter.to } : {}),
        },
      });
    }
    if (filter.statuses) and.push({ status: { in: filter.statuses } });
    if (filter.vehicleClassId) {
      and.push({
        applicationVehicleClass: {
          is: { vehicleClassId: filter.vehicleClassId },
        },
      });
    }
    const location = filter.location?.trim();
    if (location) {
      and.push({ location: { contains: location, mode: 'insensitive' } });
    }
    const term = filter.search?.trim();
    if (term) and.push({ application: { is: { OR: searchWhere(term) } } });
    const rows = await this.tx.client.practicalTestAttempt.findMany({
      where: { AND: and },
      select: {
        ...ROW,
        applicationVehicleClass: CLASS_CODE,
        application: APPLICATION,
        resultRecordedBy: PERSON,
      },
      orderBy: [
        { scheduledDate: 'asc' },
        { applicationId: 'asc' },
        { id: 'asc' },
      ],
      take: limit,
    });
    return rows.map(({ applicationVehicleClass, application, ...r }) => ({
      ...r,
      vehicleClassCode: applicationVehicleClass.vehicleClass.code,
      application: applicationOf(application),
    }));
  }

  async unscheduledClasses(
    tenantId: string,
    branchId: string,
    limit: number,
  ): Promise<UnscheduledClass[]> {
    const rows = await this.tx.client.applicationVehicleClass.findMany({
      where: {
        tenantId,
        status: 'ACTIVE',
        application: { is: { branchId, status: 'ACTIVE' } },
        stages: {
          some: {
            stageType: 'PRACTICAL_TEST',
            OR: [
              { resolvedApplicability: { in: ['REQUIRED', 'OPTIONAL'] } },
              {
                resolvedApplicability: null,
                configuredApplicability: { in: ['REQUIRED', 'OPTIONAL'] },
              },
            ],
          },
        },
        learnerEntitlements: { some: { isCurrent: true, status: 'RECORDED' } },
        practicalTestAttempts: {
          none: {
            OR: [
              { status: { in: ['SCHEDULED', 'AWAITING_RESULT'] } },
              { status: 'COMPLETED', result: 'PASSED' },
            ],
          },
        },
      },
      select: {
        id: true,
        vehicleClass: { select: { code: true } },
        application: APPLICATION,
        practicalTestAttempts: {
          where: { status: { not: 'CANCELLED' } },
          select: { id: true, status: true, result: true, scheduledDate: true },
          orderBy: { appointmentNumber: 'desc' },
          take: 1,
        },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: limit,
    });
    return rows.map((r) => {
      const last = r.practicalTestAttempts[0];
      return {
        application: applicationOf(r.application),
        applicationVehicleClassId: r.id,
        vehicleClassCode: r.vehicleClass.code,
        lastOutcome: last
          ? {
              attemptId: last.id,
              status: last.status,
              result: last.result,
              scheduledDate: last.scheduledDate,
            }
          : null,
      };
    });
  }
}

const VIEW = {
  ...ROW,
  applicationVehicleClass: CLASS_CODE,
  scheduledBy: PERSON,
  checkedInBy: PERSON,
  outcomeRecordedBy: PERSON,
  resultRecordedBy: PERSON,
  cancelledBy: PERSON,
  lastCorrectedBy: PERSON,
  events: {
    select: {
      id: true,
      kind: true,
      previous: true,
      next: true,
      notes: true,
      actor: PERSON,
      createdAt: true,
    },
    orderBy: [{ createdAt: 'asc' as const }, { id: 'asc' as const }],
  },
  feeRevisions: {
    select: {
      id: true,
      revisionNumber: true,
      previousAmount: true,
      agreedAmount: true,
      agreedAt: true,
      agreedBy: PERSON,
    },
  },
} as const satisfies Prisma.PracticalTestAttemptSelect;

type ViewRow = Prisma.PracticalTestAttemptGetPayload<{ select: typeof VIEW }>;

function toView(row: ViewRow): AttemptView {
  const { feeRevisions, applicationVehicleClass, ...r } = row;
  const fee = feeRevisions[0];
  return {
    ...r,
    vehicleClassCode: applicationVehicleClass.vehicleClass.code,
    feeRevision: fee
      ? {
          id: fee.id,
          revisionNumber: fee.revisionNumber,
          previousAmount:
            fee.previousAmount === null
              ? null
              : formatLkr(centsOf(fee.previousAmount)),
          agreedAmount: formatLkr(centsOf(fee.agreedAmount)),
          agreedAt: fee.agreedAt,
          agreedBy: fee.agreedBy,
        }
      : null,
  };
}

function applicationOf(a: ApplicationSelect): WorkspaceApplication {
  return {
    id: a.id,
    applicationNumber: a.applicationNumber,
    status: a.status,
    nameWithInitials: a.applicantSnapshot?.nameWithInitials ?? '',
    hasPhoto: (a.applicantSnapshot?.photoFileId ?? null) !== null,
  };
}

/** Application number, customer number, applicant name, NIC/passport prefix. */
function searchWhere(term: string): Prisma.LicenceApplicationWhereInput[] {
  const upper = term.toUpperCase();
  const number = upper.replace(/^LA(?=\d)/, 'LA-');
  const name = { contains: term, mode: 'insensitive' as const };
  return [
    { applicationNumber: { contains: number } },
    { customer: { is: { customerNumber: { contains: upper } } } },
    {
      applicantSnapshot: {
        is: {
          OR: [
            { lastName: name },
            { otherNames: name },
            { nameWithInitials: name },
            { nicNumber: { startsWith: upper } },
            { passportNumber: { startsWith: upper } },
          ],
        },
      },
    },
  ];
}

export function unresolvedExists(): AppError {
  return new AppError(
    'CONFLICT',
    'PRACTICAL_TEST_UNRESOLVED_ATTEMPT_EXISTS',
    'This class already has an open practical test appointment',
  );
}
