import { duplicateCurrent } from '../domain/permit-rules.js';
import { Injectable } from '@nestjs/common';
import { AppError } from '../../../common/errors/app-error.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import { violatedUniqueIndex } from '../../../prisma/prisma-errors.js';
import { TransactionManager } from '../../../prisma/transaction-manager.js';
import { centsOf, formatLkr } from '../../finances/domain/money.js';
import type {
  EntitlementRecord,
  PermitRecord,
} from '../domain/permit-coverage.js';
import type {
  EntitlementChange,
  LearnerPermitRepository,
  NewEntitlement,
  NewPermit,
  NewPermitEvent,
  PermitChange,
  PermitView,
} from '../interfaces/learner-permit.repository.js';

const REQUEST_KEY = 'learner_permits_request_key';
const CURRENT_KEY = 'learner_entitlements_current_key';
const PREVIOUS_KEY = 'learner_entitlements_previous_key';
const PERSON = { select: { id: true, fullName: true } } as const;

const PERMIT = {
  id: true,
  applicationId: true,
  permitNumber: true,
  issuedDate: true,
  expiryDate: true,
  issuingOffice: true,
  issuanceType: true,
  previousPermitId: true,
  status: true,
  statusEffectiveDate: true,
  statusReason: true,
  statusReference: true,
  statusRecordedAt: true,
  prerequisiteReconciliationReason: true,
  fileId: true,
  notes: true,
  version: true,
  clientRequestId: true,
  recordedAt: true,
} as const satisfies Prisma.LearnerPermitSelect;

const ENTITLEMENT = {
  id: true,
  permitId: true,
  applicationVehicleClassId: true,
  entitlementIssuedDate: true,
  entitlementExpiryDate: true,
  continuity: true,
  recognisedLearnerSinceDate: true,
  continuityReference: true,
  previousEntitlementId: true,
  isCurrent: true,
  status: true,
  statusEffectiveDate: true,
  statusRecordedAt: true,
  officialRestrictions: true,
  notes: true,
  confirmedAt: true,
  version: true,
  recordedAt: true,
} as const satisfies Prisma.LearnerPermitEntitlementSelect;

@Injectable()
export class PrismaLearnerPermitRepository implements LearnerPermitRepository {
  constructor(private readonly tx: TransactionManager) {}

  async createPermit(permit: NewPermit): Promise<string> {
    try {
      const row = await this.tx.client.learnerPermit.create({
        data: permit,
        select: { id: true },
      });
      return row.id;
    } catch (error) {
      if (violatedUniqueIndex(error, [REQUEST_KEY]) === REQUEST_KEY) {
        throw new AppError(
          'CONFLICT',
          'REQUEST_ID_REUSED',
          'This request id was already used for a different request',
        );
      }
      throw error;
    }
  }

  async createEntitlement(entitlement: NewEntitlement): Promise<string> {
    try {
      const row = await this.tx.client.learnerPermitEntitlement.create({
        data: { ...entitlement, isCurrent: true },
        select: { id: true },
      });
      return row.id;
    } catch (error) {
      const index = violatedUniqueIndex(error, [CURRENT_KEY, PREVIOUS_KEY]);
      if (index === CURRENT_KEY || index === PREVIOUS_KEY) {
        throw duplicateCurrent();
      }
      throw error;
    }
  }

  findPermit(tenantId: string, id: string): Promise<PermitRecord | null> {
    return this.tx.client.learnerPermit.findFirst({
      where: { tenantId, id },
      select: PERMIT,
    });
  }

  findPermitByRequest(
    tenantId: string,
    clientRequestId: string,
  ): Promise<PermitRecord | null> {
    return this.tx.client.learnerPermit.findFirst({
      where: { tenantId, clientRequestId },
      select: PERMIT,
    });
  }

  findEntitlement(
    tenantId: string,
    id: string,
  ): Promise<(EntitlementRecord & { applicationId: string }) | null> {
    return this.tx.client.learnerPermitEntitlement.findFirst({
      where: { tenantId, id },
      select: { ...ENTITLEMENT, applicationId: true },
    });
  }

  listPermits(
    tenantId: string,
    applicationId: string,
  ): Promise<PermitRecord[]> {
    return this.tx.client.learnerPermit.findMany({
      where: { tenantId, applicationId },
      select: PERMIT,
      orderBy: [{ issuedDate: 'asc' }, { recordedAt: 'asc' }],
    });
  }

  listEntitlements(
    tenantId: string,
    applicationId: string,
  ): Promise<EntitlementRecord[]> {
    return this.tx.client.learnerPermitEntitlement.findMany({
      where: { tenantId, applicationId },
      select: ENTITLEMENT,
      orderBy: [{ recordedAt: 'asc' }, { id: 'asc' }],
    });
  }

  async updatePermit(
    tenantId: string,
    applicationId: string,
    id: string,
    change: PermitChange,
    expectedVersion?: number,
  ): Promise<boolean> {
    const { count } = await this.tx.client.learnerPermit.updateMany({
      where: {
        tenantId,
        applicationId,
        id,
        ...(expectedVersion === undefined ? {} : { version: expectedVersion }),
      },
      data: { ...change, version: { increment: 1 } },
    });
    return count === 1;
  }

  async updateEntitlement(
    tenantId: string,
    applicationId: string,
    id: string,
    change: EntitlementChange,
    expectedVersion?: number,
  ): Promise<boolean> {
    const { count } = await this.tx.client.learnerPermitEntitlement.updateMany({
      where: {
        tenantId,
        applicationId,
        id,
        ...(expectedVersion === undefined ? {} : { version: expectedVersion }),
      },
      data: { ...change, version: { increment: 1 } },
    });
    return count === 1;
  }

  async addEvent(event: NewPermitEvent): Promise<void> {
    const { previous, next, ...rest } = event;
    await this.tx.client.learnerPermitEvent.create({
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

  async views(tenantId: string, applicationId: string): Promise<PermitView[]> {
    const rows = await this.tx.client.learnerPermit.findMany({
      where: { tenantId, applicationId },
      select: {
        ...PERMIT,
        recordedBy: PERSON,
        statusRecordedBy: PERSON,
        entitlements: {
          select: {
            ...ENTITLEMENT,
            recordedBy: PERSON,
            continuityConfirmedAt: true,
            continuityConfirmedBy: PERSON,
            applicationVehicleClass: {
              select: { vehicleClass: { select: { code: true } } },
            },
          },
          orderBy: [{ recordedAt: 'asc' }, { id: 'asc' }],
        },
        events: {
          select: {
            id: true,
            entitlementId: true,
            kind: true,
            previous: true,
            next: true,
            notes: true,
            fileId: true,
            actor: PERSON,
            createdAt: true,
          },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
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
      orderBy: [{ issuedDate: 'desc' }, { recordedAt: 'desc' }],
    });
    return rows.map(({ feeRevisions, entitlements, ...permit }) => {
      const fee = feeRevisions[0];
      return {
        ...permit,
        entitlements: entitlements.map(({ applicationVehicleClass, ...e }) => ({
          ...e,
          vehicleClassCode: applicationVehicleClass.vehicleClass.code,
        })),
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
    });
  }
}
