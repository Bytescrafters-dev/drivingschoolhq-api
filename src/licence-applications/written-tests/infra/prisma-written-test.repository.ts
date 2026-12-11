import { Injectable } from '@nestjs/common';
import { AppError } from '../../../common/errors/app-error.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import { violatedUniqueIndex } from '../../../prisma/prisma-errors.js';
import { TransactionManager } from '../../../prisma/transaction-manager.js';
import { formatLkr, centsOf } from '../../finances/domain/money.js';
import type {
  AttemptChange,
  AttemptRow,
  AttemptView,
  NewAttempt,
  QueueApplication,
  WrittenTestRepository,
} from '../interfaces/written-test.repository.js';

const UNRESOLVED_KEY = 'written_test_attempts_unresolved_key';
const REQUEST_KEY = 'written_test_attempts_request_key';
const PERSON = { select: { id: true, fullName: true } } as const;

const ROW = {
  id: true,
  applicationId: true,
  applicationStageId: true,
  appointmentNumber: true,
  scheduledDate: true,
  scheduledTime: true,
  location: true,
  language: true,
  method: true,
  examReference: true,
  appointmentNotes: true,
  status: true,
  actualExamDate: true,
  attendanceRecordedAt: true,
  attendanceRecordedByTenantUserId: true,
  absenceNotes: true,
  result: true,
  score: true,
  maximumScore: true,
  resultReference: true,
  resultNotes: true,
  resultRecordedAt: true,
  resultRecordedByTenantUserId: true,
  rescheduledFromAttemptId: true,
  historical: true,
  version: true,
  clientRequestId: true,
} as const satisfies Prisma.WrittenTestAttemptSelect;

@Injectable()
export class PrismaWrittenTestRepository implements WrittenTestRepository {
  constructor(private readonly tx: TransactionManager) {}

  async create(attempt: NewAttempt): Promise<string> {
    const { outcome, ...rest } = attempt;
    try {
      const row = await this.tx.client.writtenTestAttempt.create({
        data: { ...rest, ...outcome },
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
    return this.tx.client.writtenTestAttempt.findFirst({
      where: { tenantId, id },
      select: ROW,
    });
  }

  findByRequest(
    tenantId: string,
    clientRequestId: string,
  ): Promise<AttemptRow | null> {
    return this.tx.client.writtenTestAttempt.findFirst({
      where: { tenantId, clientRequestId },
      select: ROW,
    });
  }

  listFor(tenantId: string, applicationId: string): Promise<AttemptRow[]> {
    return this.tx.client.writtenTestAttempt.findMany({
      where: { tenantId, applicationId },
      select: ROW,
      orderBy: { appointmentNumber: 'asc' },
    });
  }

  async nextNumber(tenantId: string, applicationId: string): Promise<number> {
    const last = await this.tx.client.writtenTestAttempt.findFirst({
      where: { tenantId, applicationId },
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
      const { count } = await this.tx.client.writtenTestAttempt.updateMany({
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

  async addEvent(event: {
    tenantId: string;
    applicationId: string;
    attemptId: string;
    kind: Prisma.WrittenTestAttemptEventUncheckedCreateInput['kind'];
    previous?: Record<string, unknown> | null;
    next?: Record<string, unknown> | null;
    notes?: string | null;
    actorTenantUserId: string;
  }): Promise<void> {
    const { previous, next, ...rest } = event;
    await this.tx.client.writtenTestAttemptEvent.create({
      data: {
        ...rest,
        ...(previous ? { previous: previous as Prisma.InputJsonValue } : {}),
        ...(next ? { next: next as Prisma.InputJsonValue } : {}),
      },
      select: { id: true },
    });
  }

  async addAcknowledgements(
    acks: {
      tenantId: string;
      applicationId: string;
      attemptId: string;
      warningCode: string;
      fingerprint: string;
      details: Record<string, unknown>;
      actorTenantUserId: string;
    }[],
  ): Promise<void> {
    if (acks.length === 0) return;
    await this.tx.client.writtenTestReadinessAcknowledgement.createMany({
      data: acks.map((a) => ({
        ...a,
        details: a.details as Prisma.InputJsonValue,
      })),
    });
  }

  async views(
    tenantId: string,
    applicationId: string,
    page: { page: number; pageSize: number } | null,
  ): Promise<{ items: AttemptView[]; total: number }> {
    const where = { tenantId, applicationId };
    const [rows, total] = await Promise.all([
      this.tx.client.writtenTestAttempt.findMany({
        where,
        select: {
          ...ROW,
          scheduledBy: PERSON,
          scheduledAt: true,
          attendanceRecordedBy: PERSON,
          resultRecordedBy: PERSON,
          cancelledAt: true,
          cancelledBy: PERSON,
          cancellationReason: true,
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
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          },
          acknowledgements: {
            select: {
              id: true,
              warningCode: true,
              details: true,
              actor: PERSON,
              createdAt: true,
            },
            orderBy: { createdAt: 'asc' },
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
        },
        orderBy: { appointmentNumber: 'desc' },
        ...(page
          ? { skip: (page.page - 1) * page.pageSize, take: page.pageSize }
          : {}),
      }),
      this.tx.client.writtenTestAttempt.count({ where }),
    ]);
    return {
      items: rows.map(({ feeRevisions, ...r }) => {
        const fee = feeRevisions[0];
        return {
          ...r,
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
      }),
      total,
    };
  }

  async queueApplications(
    tenantId: string,
    branchId: string,
    search: string | undefined,
    limit: number,
  ): Promise<QueueApplication[]> {
    const and: Prisma.LicenceApplicationWhereInput[] = [
      {
        tenantId,
        branchId,
        status: { in: ['DRAFT', 'ACTIVE', 'ON_HOLD'] },
        stages: {
          some: {
            stageType: 'WRITTEN_TEST',
            OR: [
              { resolvedApplicability: { in: ['REQUIRED', 'OPTIONAL'] } },
              {
                resolvedApplicability: null,
                configuredApplicability: {
                  in: ['REQUIRED', 'OPTIONAL', 'CONDITIONAL'],
                },
              },
            ],
          },
        },
      },
    ];
    const term = search?.trim();
    if (term) and.push({ OR: searchWhere(term) });
    const rows = await this.tx.client.licenceApplication.findMany({
      where: { AND: and },
      select: {
        id: true,
        applicationNumber: true,
        status: true,
        createdAt: true,
        applicantSnapshot: {
          select: { nameWithInitials: true, photoFileId: true },
        },
        applicationTypeVersion: {
          select: { applicationType: { select: { code: true, name: true } } },
        },
        stages: {
          where: { stageType: 'WRITTEN_TEST' },
          select: {
            configuredApplicability: true,
            resolvedApplicability: true,
          },
        },
      },
      // Newest first, so a bounded read keeps the most recent cases.
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit,
    });
    return rows.map((r) => ({
      id: r.id,
      applicationNumber: r.applicationNumber,
      status: r.status,
      nameWithInitials: r.applicantSnapshot!.nameWithInitials,
      hasPhoto: r.applicantSnapshot!.photoFileId !== null,
      applicationType: r.applicationTypeVersion.applicationType,
      writtenTestApplicability:
        r.stages[0]!.resolvedApplicability ??
        r.stages[0]!.configuredApplicability,
      createdAt: r.createdAt,
    }));
  }

  attemptsOf(
    tenantId: string,
    applicationIds: string[],
  ): Promise<AttemptRow[]> {
    if (applicationIds.length === 0) return Promise.resolve([]);
    return this.tx.client.writtenTestAttempt.findMany({
      where: { tenantId, applicationId: { in: applicationIds } },
      select: ROW,
    });
  }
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
    'UNRESOLVED_WRITTEN_TEST_EXISTS',
    'Record the outcome of the current appointment first',
  );
}
