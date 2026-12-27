import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../../../generated/prisma/client.js';
import { VehicleTrainingCertificateStatus } from '../../../../generated/prisma/enums.js';
import { AppError } from '../../../../common/errors/app-error.js';
import { toIsoDate } from '../../../../common/time/calendar-date.js';
import { violatedUniqueIndex } from '../../../../prisma/prisma-errors.js';
import { TransactionManager } from '../../../../prisma/transaction-manager.js';
import { CERTIFICATE_EXPIRY_WARNING_DAYS } from '../domain/certificate-status.js';
import type {
  CertificateStatusFacts,
  NewTrainingCertificate,
  TrainingCertificate,
  TrainingCertificateFields,
  TrainingCertificateRepository,
} from '../interfaces/training-certificate.repository.js';

const REQUEST_INDEX =
  'vehicle_training_certificates_tenantId_clientRequestId_key';

const PERSON = { select: { id: true, fullName: true } } as const;

const CERTIFICATE_SELECT = {
  id: true,
  tenantId: true,
  vehicleId: true,
  certificateNumber: true,
  inspectionDate: true,
  issuedDate: true,
  expiryDate: true,
  notes: true,
  status: true,
  voidReason: true,
  voidedAt: true,
  voidedBy: PERSON,
  version: true,
  clientRequestId: true,
  recordedBy: PERSON,
  recordedAt: true,
  updatedAt: true,
} as const satisfies Prisma.VehicleTrainingCertificateSelect;

const NEWEST_FIRST = [
  { issuedDate: 'desc' },
  { recordedAt: 'desc' },
  { id: 'desc' },
] as const satisfies Prisma.VehicleTrainingCertificateOrderByWithRelationInput[];

const RECORDED = VehicleTrainingCertificateStatus.RECORDED;

@Injectable()
export class PrismaTrainingCertificateRepository implements TrainingCertificateRepository {
  constructor(private readonly tx: TransactionManager) {}

  async list(
    tenantId: string,
    vehicleId: string,
    page: { page: number; pageSize: number },
  ): Promise<{ items: TrainingCertificate[]; total: number }> {
    const where = { tenantId, vehicleId };
    const [items, total] = await Promise.all([
      this.tx.client.vehicleTrainingCertificate.findMany({
        where,
        select: CERTIFICATE_SELECT,
        orderBy: [...NEWEST_FIRST],
        skip: (page.page - 1) * page.pageSize,
        take: page.pageSize,
      }),
      this.tx.client.vehicleTrainingCertificate.count({ where }),
    ]);
    return { items, total };
  }

  findById(
    tenantId: string,
    vehicleId: string,
    id: string,
  ): Promise<TrainingCertificate | null> {
    return this.tx.client.vehicleTrainingCertificate.findFirst({
      where: { tenantId, vehicleId, id },
      select: CERTIFICATE_SELECT,
    });
  }

  findByRequestId(
    tenantId: string,
    clientRequestId: string,
  ): Promise<TrainingCertificate | null> {
    return this.tx.client.vehicleTrainingCertificate.findUnique({
      where: { tenantId_clientRequestId: { tenantId, clientRequestId } },
      select: CERTIFICATE_SELECT,
    });
  }

  async hasRecorded(tenantId: string, vehicleId: string): Promise<boolean> {
    const row = await this.tx.client.vehicleTrainingCertificate.findFirst({
      where: { tenantId, vehicleId, status: RECORDED },
      select: { id: true },
    });
    return !!row;
  }

  async create(record: NewTrainingCertificate): Promise<TrainingCertificate> {
    try {
      return await this.tx.client.vehicleTrainingCertificate.create({
        data: record,
        select: CERTIFICATE_SELECT,
      });
    } catch (error) {
      if (violatedUniqueIndex(error, [REQUEST_INDEX]) === REQUEST_INDEX) {
        throw new AppError(
          'CONFLICT',
          'REQUEST_ID_REUSED',
          'This request id was already used for another request',
        );
      }
      throw error;
    }
  }

  correct(
    tenantId: string,
    id: string,
    fields: TrainingCertificateFields,
  ): Promise<TrainingCertificate> {
    return this.tx.client.vehicleTrainingCertificate.update({
      where: { tenantId_id: { tenantId, id } },
      data: { ...fields, version: { increment: 1 } },
      select: CERTIFICATE_SELECT,
    });
  }

  void(
    tenantId: string,
    id: string,
    input: { reason: string; at: Date; byTenantUserId: string },
  ): Promise<TrainingCertificate> {
    return this.tx.client.vehicleTrainingCertificate.update({
      where: { tenantId_id: { tenantId, id } },
      data: {
        status: VehicleTrainingCertificateStatus.VOIDED,
        voidReason: input.reason,
        voidedAt: input.at,
        voidedByTenantUserId: input.byTenantUserId,
      },
      select: CERTIFICATE_SELECT,
    });
  }

  async statusFacts(
    tenantId: string,
    vehicleIds: string[],
    day: Date,
  ): Promise<Map<string, CertificateStatusFacts>> {
    const facts = new Map<string, CertificateStatusFacts>();
    if (vehicleIds.length === 0) return facts;
    const scope = { tenantId, vehicleId: { in: vehicleIds }, status: RECORDED };
    const [covering, expired] = await Promise.all([
      this.tx.client.vehicleTrainingCertificate.findMany({
        where: { ...scope, issuedDate: { lte: day }, expiryDate: { gte: day } },
        select: CERTIFICATE_SELECT,
        orderBy: [...NEWEST_FIRST],
      }),
      this.tx.client.vehicleTrainingCertificate.groupBy({
        by: ['vehicleId'],
        where: { ...scope, expiryDate: { lt: day } },
        _max: { expiryDate: true },
      }),
    ]);
    const entry = (vehicleId: string) => {
      let fact = facts.get(vehicleId);
      if (!fact) {
        fact = { covering: [], lastExpiry: null };
        facts.set(vehicleId, fact);
      }
      return fact;
    };
    for (const record of covering)
      entry(record.vehicleId).covering.push(record);
    for (const group of expired) {
      entry(group.vehicleId).lastExpiry = group._max.expiryDate;
    }
    return facts;
  }

  /**
   * The effective record per vehicle uses the same order as
   * `effectiveCertificate` (newest issue, then recording, then id).
   */
  async vehicleIdsMatching(
    tenantId: string,
    day: Date,
    filter: {
      status?: 'VALID' | 'EXPIRING_SOON' | 'EXPIRED';
      expiresBy?: Date;
    },
  ): Promise<string[]> {
    const today = toIsoDate(day);
    const status = filter.status ?? null;
    const expiresBy = filter.expiresBy ? toIsoDate(filter.expiresBy) : null;
    const rows = await this.tx.client.$queryRaw<{ vehicleId: string }[]>`
      WITH effective AS (
        SELECT DISTINCT ON ("vehicleId") "vehicleId", "expiryDate"
        FROM vehicle_training_certificates
        WHERE "tenantId" = ${tenantId}::uuid AND status = 'RECORDED'
          AND "issuedDate" <= ${today}::date AND "expiryDate" >= ${today}::date
        ORDER BY "vehicleId", "issuedDate" DESC, "recordedAt" DESC, id DESC
      )
      SELECT "vehicleId" FROM effective
      WHERE (${status}::text IS NULL
             OR (${status}::text = 'VALID'
                 AND "expiryDate" > ${today}::date + ${CERTIFICATE_EXPIRY_WARNING_DAYS}::int)
             OR (${status}::text = 'EXPIRING_SOON'
                 AND "expiryDate" <= ${today}::date + ${CERTIFICATE_EXPIRY_WARNING_DAYS}::int))
        AND (${expiresBy}::date IS NULL OR "expiryDate" <= ${expiresBy}::date)
      UNION
      SELECT DISTINCT c."vehicleId"
      FROM vehicle_training_certificates c
      WHERE ${status}::text = 'EXPIRED' AND ${expiresBy}::date IS NULL
        AND c."tenantId" = ${tenantId}::uuid AND c.status = 'RECORDED'
        AND c."expiryDate" < ${today}::date
        AND NOT EXISTS (SELECT 1 FROM effective e WHERE e."vehicleId" = c."vehicleId")`;
    return rows.map((r) => r.vehicleId);
  }
}
