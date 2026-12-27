import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../../common/clock/clock.js';
import { AppError } from '../../../common/errors/app-error.js';
import type { RequestMeta } from '../../../common/http/request-meta.js';
import {
  businessToday,
  parseIsoDate,
  toIsoDate,
} from '../../../common/time/calendar-date.js';
import {
  VehicleOwnershipType,
  VehicleTrainingCertificateStatus,
} from '../../../generated/prisma/enums.js';
import { TransactionManager } from '../../../prisma/transaction-manager.js';
import {
  TenantAuditAction,
  TenantAuditTarget,
} from '../../audit/common/tenant-audit-action.js';
import { TenantAuditService } from '../../audit/tenant-audit.service.js';
import type { AuthenticatedTenantUser } from '../../auth/interfaces/authenticated-tenant-user.js';
import { blankToNull } from '../availability/booking-lifecycle.js';
import type { Vehicle } from '../interfaces/vehicle.repository.js';
import { VehiclesService } from '../vehicles.service.js';
import {
  assertCertificateDates,
  type CertificateSummary,
  certificateSummary,
} from './domain/certificate-status.js';
import {
  TRAINING_CERTIFICATE_REPOSITORY,
  type TrainingCertificate,
  type TrainingCertificateFields,
  type TrainingCertificateRepository,
} from './interfaces/training-certificate.repository.js';

export interface RecordCertificateInput {
  requestId: string;
  certificateNumber?: string | null;
  inspectionDate?: string | null;
  issuedDate: string;
  expiryDate: string;
  notes?: string | null;
}

export interface CorrectCertificateInput {
  expectedVersion: number;
  reason: string;
  certificateNumber?: string | null;
  inspectionDate?: string | null;
  issuedDate?: string;
  expiryDate?: string;
  notes?: string | null;
}

export interface CertificateResult {
  certificate: TrainingCertificate;
  summary: CertificateSummary<TrainingCertificate>;
}

const FIELDS: (keyof TrainingCertificateFields)[] = [
  'certificateNumber',
  'inspectionDate',
  'issuedDate',
  'expiryDate',
  'notes',
];

/**
 * DMT training vehicle certificates of the school's own vehicles, as the
 * school records them. Informational only: nothing here gates training,
 * tests, loans or rentals, and no scans are stored.
 * - home-branch staff record (VEHICLES_OPERATE), renew (a new record, history
 *   kept) and correct data-entry mistakes (expectedVersion + reason);
 *   voiding a record entered in error needs VEHICLES_MANAGE (route);
 * - retired vehicles and closed home branches are read-only;
 * - writes lock the vehicle row and are audited in the same transaction.
 */
@Injectable()
export class VehicleTrainingCertificatesService {
  constructor(
    @Inject(TRAINING_CERTIFICATE_REPOSITORY)
    private readonly certificates: TrainingCertificateRepository,
    private readonly vehicles: VehiclesService,
    private readonly audit: TenantAuditService,
    private readonly tx: TransactionManager,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** Summary for today and the history (newest issue first). */
  async list(
    actor: AuthenticatedTenantUser,
    vehicleId: string,
    page: { page: number; pageSize: number },
  ): Promise<{
    summary: CertificateSummary<TrainingCertificate> | null;
    items: TrainingCertificate[];
    total: number;
  }> {
    const vehicle = await this.vehicles.findVisible(actor, vehicleId);
    if (vehicle.ownershipType !== VehicleOwnershipType.TENANT_OWNED) {
      return { summary: null, items: [], total: 0 };
    }
    const [summary, history] = await Promise.all([
      this.summaryFor(actor.tenantId, vehicleId),
      this.certificates.list(actor.tenantId, vehicleId, page),
    ]);
    return { summary, ...history };
  }

  /** Records a certificate; a later one for the same vehicle is a renewal. */
  async record(
    actor: AuthenticatedTenantUser,
    vehicleId: string,
    input: RecordCertificateInput,
    meta: RequestMeta,
  ): Promise<CertificateResult & { replayed: boolean }> {
    const fields: TrainingCertificateFields = {
      certificateNumber: blankToNull(input.certificateNumber),
      inspectionDate: parseDate(input.inspectionDate, 'inspectionDate'),
      issuedDate: parseDate(input.issuedDate, 'issuedDate')!,
      expiryDate: parseDate(input.expiryDate, 'expiryDate')!,
      notes: blankToNull(input.notes),
    };
    assertCertificateDates(fields, this.today());
    const { certificate, replayed } = await this.tx.run(async () => {
      const vehicle = await this.lockCertifiable(actor, vehicleId);
      const previous = await this.certificates.findByRequestId(
        actor.tenantId,
        input.requestId,
      );
      if (previous) {
        if (previous.vehicleId !== vehicleId || !sameFields(previous, fields)) {
          throw requestReused();
        }
        return { certificate: previous, replayed: true };
      }
      const renewal = await this.certificates.hasRecorded(
        actor.tenantId,
        vehicleId,
      );
      const created = await this.certificates.create({
        tenantId: actor.tenantId,
        vehicleId,
        clientRequestId: input.requestId,
        recordedByTenantUserId: actor.id,
        ...fields,
      });
      await this.audited(
        actor,
        vehicle,
        renewal
          ? TenantAuditAction.VEHICLE_TRAINING_CERTIFICATE_RENEWED
          : TenantAuditAction.VEHICLE_TRAINING_CERTIFICATE_RECORDED,
        meta,
        { certificateId: created.id, ...auditFields(fields) },
      );
      return { certificate: created, replayed: false };
    });
    return {
      certificate,
      replayed,
      summary: await this.summaryFor(actor.tenantId, vehicleId),
    };
  }

  /** A data-entry correction of a recorded certificate. */
  async correct(
    actor: AuthenticatedTenantUser,
    vehicleId: string,
    certificateId: string,
    input: CorrectCertificateInput,
    meta: RequestMeta,
  ): Promise<CertificateResult> {
    const certificate = await this.tx.run(async () => {
      const vehicle = await this.lockCertifiable(actor, vehicleId);
      const current = await this.recordedOf(actor, vehicleId, certificateId);
      if (current.version !== input.expectedVersion) throw stale(current);
      const next: TrainingCertificateFields = {
        certificateNumber:
          input.certificateNumber === undefined
            ? current.certificateNumber
            : blankToNull(input.certificateNumber),
        inspectionDate:
          input.inspectionDate === undefined
            ? current.inspectionDate
            : parseDate(input.inspectionDate, 'inspectionDate'),
        issuedDate:
          parseDate(input.issuedDate, 'issuedDate') ?? current.issuedDate,
        expiryDate:
          parseDate(input.expiryDate, 'expiryDate') ?? current.expiryDate,
        notes:
          input.notes === undefined ? current.notes : blankToNull(input.notes),
      };
      const changes = changedFields(current, next);
      if (Object.keys(changes).length === 0) return current;
      assertCertificateDates(next, this.today());
      const corrected = await this.certificates.correct(
        actor.tenantId,
        current.id,
        next,
      );
      await this.audited(
        actor,
        vehicle,
        TenantAuditAction.VEHICLE_TRAINING_CERTIFICATE_CORRECTED,
        meta,
        { certificateId: current.id, reason: input.reason, changes },
      );
      return corrected;
    });
    return {
      certificate,
      summary: await this.summaryFor(actor.tenantId, vehicleId),
    };
  }

  /** Marks a record entered in error as VOIDED (final; history kept). */
  async void(
    actor: AuthenticatedTenantUser,
    vehicleId: string,
    certificateId: string,
    reason: string,
    meta: RequestMeta,
  ): Promise<CertificateResult> {
    const certificate = await this.tx.run(async () => {
      const vehicle = await this.lockCertifiable(actor, vehicleId);
      const current = await this.recordedOf(actor, vehicleId, certificateId);
      const voided = await this.certificates.void(actor.tenantId, current.id, {
        reason,
        at: this.clock.now(),
        byTenantUserId: actor.id,
      });
      await this.audited(
        actor,
        vehicle,
        TenantAuditAction.VEHICLE_TRAINING_CERTIFICATE_VOIDED,
        meta,
        {
          certificateId: current.id,
          reason,
          ...auditFields(current),
        },
      );
      return voided;
    });
    return {
      certificate,
      summary: await this.summaryFor(actor.tenantId, vehicleId),
    };
  }

  private today(): Date {
    return businessToday(this.clock.now());
  }

  private async summaryFor(
    tenantId: string,
    vehicleId: string,
  ): Promise<CertificateSummary<TrainingCertificate>> {
    const today = this.today();
    const facts = (
      await this.certificates.statusFacts(tenantId, [vehicleId], today)
    ).get(vehicleId);
    return certificateSummary(
      facts?.covering ?? [],
      facts?.lastExpiry ?? null,
      today,
    );
  }

  /**
   * Home-branch staff of a school vehicle that is not retired, home branch
   * ACTIVE (as maintenance). Borrowing staff get VEHICLE_HOME_BRANCH_ONLY,
   * outside vehicles VEHICLE_NOT_TENANT_OWNED (they have no home branch).
   * Locks the vehicle row.
   */
  private lockCertifiable(
    actor: AuthenticatedTenantUser,
    vehicleId: string,
  ): Promise<Vehicle> {
    return this.vehicles.lockWorkable(actor, vehicleId);
  }

  /** The vehicle's own certificate (another vehicle's id → 404), not voided. */
  private async recordedOf(
    actor: AuthenticatedTenantUser,
    vehicleId: string,
    certificateId: string,
  ): Promise<TrainingCertificate> {
    const certificate = await this.certificates.findById(
      actor.tenantId,
      vehicleId,
      certificateId,
    );
    if (!certificate) {
      throw new AppError(
        'NOT_FOUND',
        'TRAINING_CERTIFICATE_NOT_FOUND',
        'Training certificate not found',
      );
    }
    if (certificate.status === VehicleTrainingCertificateStatus.VOIDED) {
      throw new AppError(
        'CONFLICT',
        'TRAINING_CERTIFICATE_VOIDED',
        'This certificate record was voided and can no longer change',
      );
    }
    return certificate;
  }

  private audited(
    actor: AuthenticatedTenantUser,
    vehicle: Vehicle,
    action: TenantAuditAction,
    meta: RequestMeta,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    return this.audit.record({
      tenantId: actor.tenantId,
      actorTenantUserId: actor.id,
      action,
      target: { type: TenantAuditTarget.VEHICLE, id: vehicle.id },
      branchId: vehicle.homeBranchId ?? undefined,
      metadata: { registrationNumber: vehicle.registrationNumber, ...metadata },
      meta,
    });
  }
}

function parseDate(
  value: string | null | undefined,
  field: string,
): Date | null {
  if (value === null || value === undefined) return null;
  try {
    return parseIsoDate(value);
  } catch {
    throw new AppError(
      'BAD_REQUEST',
      'INVALID_DATE',
      `${field} must be a valid YYYY-MM-DD date`,
    );
  }
}

type Comparable = string | null;

function comparable(
  value: TrainingCertificateFields[keyof TrainingCertificateFields],
): Comparable {
  return value instanceof Date ? toIsoDate(value) : value;
}

function changedFields(
  current: TrainingCertificateFields,
  next: TrainingCertificateFields,
): Record<string, { from: Comparable; to: Comparable }> {
  const changes: Record<string, { from: Comparable; to: Comparable }> = {};
  for (const field of FIELDS) {
    const from = comparable(current[field]);
    const to = comparable(next[field]);
    if (from !== to) changes[field] = { from, to };
  }
  return changes;
}

function sameFields(
  a: TrainingCertificateFields,
  b: TrainingCertificateFields,
): boolean {
  return Object.keys(changedFields(a, b)).length === 0;
}

function auditFields(fields: TrainingCertificateFields) {
  return {
    certificateNumber: fields.certificateNumber,
    inspectionDate: fields.inspectionDate
      ? toIsoDate(fields.inspectionDate)
      : null,
    issuedDate: toIsoDate(fields.issuedDate),
    expiryDate: toIsoDate(fields.expiryDate),
  };
}

function stale(certificate: TrainingCertificate): AppError {
  return new AppError(
    'CONFLICT',
    'TRAINING_CERTIFICATE_STALE_VERSION',
    'The certificate record changed meanwhile: reload it',
    { version: certificate.version },
  );
}

function requestReused(): AppError {
  return new AppError(
    'CONFLICT',
    'REQUEST_ID_REUSED',
    'This request id was already used for a different certificate',
  );
}
