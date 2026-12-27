import { Injectable } from '@nestjs/common';
import { AppError } from '../../../common/errors/app-error.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import { violatedUniqueIndex } from '../../../prisma/prisma-errors.js';
import { TransactionManager } from '../../../prisma/transaction-manager.js';
import type {
  EntitlementFact,
  IssuanceChange,
  IssuanceClassChange,
  IssuanceRow,
  IssuanceView,
  LicenceIssuanceRepository,
  NewIssuance,
  NewIssuanceEvent,
} from '../interfaces/licence-issuance.repository.js';

const RECORDED_KEY = 'licence_issuances_recorded_key';
const REQUEST_KEY = 'licence_issuances_request_key';
const PERSON = { select: { id: true, fullName: true } } as const;

const CLASS_ROW = {
  id: true,
  applicationVehicleClassId: true,
  vehicleClassCode: true,
  practicalTestAttemptId: true,
  learnerPermitEntitlementId: true,
  endorsedDate: true,
} as const satisfies Prisma.LicenceIssuanceClassSelect;

const ROW = {
  id: true,
  applicationId: true,
  applicationStageId: true,
  issuanceType: true,
  issuedDate: true,
  expiryDate: true,
  officialReference: true,
  notes: true,
  fileId: true,
  status: true,
  voidedAt: true,
  voidReason: true,
  version: true,
  clientRequestId: true,
  confirmedAt: true,
  confirmedByTenantUserId: true,
  lastCorrectedAt: true,
  classes: { select: CLASS_ROW, orderBy: { vehicleClassCode: 'asc' } },
} as const satisfies Prisma.LicenceIssuanceSelect;

@Injectable()
export class PrismaLicenceIssuanceRepository implements LicenceIssuanceRepository {
  constructor(private readonly tx: TransactionManager) {}

  async create(issuance: NewIssuance): Promise<string> {
    const { classes, ...rest } = issuance;
    try {
      const row = await this.tx.client.licenceIssuance.create({
        data: { ...rest, status: 'RECORDED' },
        select: { id: true },
      });
      await this.tx.client.licenceIssuanceClass.createMany({
        data: classes.map((c) => ({
          ...c,
          tenantId: issuance.tenantId,
          applicationId: issuance.applicationId,
          issuanceId: row.id,
        })),
      });
      return row.id;
    } catch (error) {
      const index = violatedUniqueIndex(error, [RECORDED_KEY, REQUEST_KEY]);
      if (index === RECORDED_KEY) {
        throw new AppError(
          'CONFLICT',
          'ISSUANCE_ALREADY_CONFIRMED_REVIEW_REQUIRED',
          'Issuance evidence is already recorded for this application: correct or void it instead',
        );
      }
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

  find(tenantId: string, id: string): Promise<IssuanceRow | null> {
    return this.tx.client.licenceIssuance.findFirst({
      where: { tenantId, id },
      select: ROW,
    });
  }

  findByRequest(
    tenantId: string,
    clientRequestId: string,
  ): Promise<IssuanceRow | null> {
    return this.tx.client.licenceIssuance.findFirst({
      where: { tenantId, clientRequestId },
      select: ROW,
    });
  }

  findRecorded(
    tenantId: string,
    applicationId: string,
  ): Promise<IssuanceRow | null> {
    return this.tx.client.licenceIssuance.findFirst({
      where: { tenantId, applicationId, status: 'RECORDED' },
      select: ROW,
    });
  }

  async update(
    tenantId: string,
    applicationId: string,
    id: string,
    change: IssuanceChange,
    expectedVersion: number,
  ): Promise<boolean> {
    const { count } = await this.tx.client.licenceIssuance.updateMany({
      where: { tenantId, applicationId, id, version: expectedVersion },
      data: { ...change, version: { increment: 1 } },
    });
    return count === 1;
  }

  async updateClass(
    tenantId: string,
    applicationId: string,
    id: string,
    change: IssuanceClassChange,
  ): Promise<void> {
    await this.tx.client.licenceIssuanceClass.updateMany({
      where: { tenantId, applicationId, id },
      data: change,
    });
  }

  async addEvent(event: NewIssuanceEvent): Promise<void> {
    const { previous, next, ...rest } = event;
    await this.tx.client.licenceIssuanceEvent.create({
      data: {
        ...rest,
        ...(previous ? { previous: previous as Prisma.InputJsonValue } : {}),
        ...(next ? { next: next as Prisma.InputJsonValue } : {}),
      },
      select: { id: true },
    });
  }

  entitlements(
    tenantId: string,
    applicationId: string,
  ): Promise<EntitlementFact[]> {
    return this.tx.client.learnerPermitEntitlement.findMany({
      where: { tenantId, applicationId },
      select: {
        id: true,
        applicationVehicleClassId: true,
        isCurrent: true,
        status: true,
      },
    });
  }

  async views(
    tenantId: string,
    applicationId: string,
  ): Promise<IssuanceView[]> {
    const rows = await this.tx.client.licenceIssuance.findMany({
      where: { tenantId, applicationId },
      orderBy: { confirmedAt: 'desc' },
      select: {
        ...ROW,
        confirmedBy: PERSON,
        voidedBy: PERSON,
        lastCorrectedBy: PERSON,
        classes: {
          select: {
            ...CLASS_ROW,
            learnerPermitEntitlement: {
              select: {
                permitId: true,
                entitlementIssuedDate: true,
                permit: { select: { issuedDate: true, expiryDate: true } },
              },
            },
            practicalTestAttempt: { select: { actualTestDate: true } },
          },
          orderBy: { vehicleClassCode: 'asc' },
        },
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
          orderBy: { createdAt: 'asc' },
        },
      },
    });
    return rows.map(({ classes, ...row }): IssuanceView => ({
      ...row,
      classes: classes.map(
        ({ learnerPermitEntitlement: e, practicalTestAttempt, ...c }) => ({
          ...c,
          entitlement: e
            ? {
                permitId: e.permitId,
                entitlementIssuedDate: e.entitlementIssuedDate,
                permitIssuedDate: e.permit.issuedDate,
                permitExpiryDate: e.permit.expiryDate,
              }
            : null,
          passDate: practicalTestAttempt?.actualTestDate ?? null,
        }),
      ),
    }));
  }
}
