import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../../common/clock/clock.js';
import { AppError } from '../../../common/errors/app-error.js';
import type { RequestMeta } from '../../../common/http/request-meta.js';
import { normalizeLkrAmount } from '../../../common/money/lkr.js';
import {
  businessToday,
  parseIsoDate,
  toIsoDate,
} from '../../../common/time/calendar-date.js';
import {
  type MaintenanceType,
  OdometerSource,
  VehicleOwnershipType,
} from '../../../generated/prisma/enums.js';
import { TransactionManager } from '../../../prisma/transaction-manager.js';
import {
  TenantAuditAction,
  TenantAuditTarget,
} from '../../audit/common/tenant-audit-action.js';
import { TenantAuditService } from '../../audit/tenant-audit.service.js';
import type { AuthenticatedTenantUser } from '../../auth/interfaces/authenticated-tenant-user.js';
import {
  VEHICLE_REPOSITORY,
  type Vehicle,
  type VehicleRepository,
} from '../interfaces/vehicle.repository.js';
import { type VehicleView, VehiclesService } from '../vehicles.service.js';
import {
  MAINTENANCE_REPOSITORY,
  type MaintenanceEditable,
  type MaintenanceRecord,
  type MaintenanceRepository,
} from './interfaces/maintenance.repository.js';
import { maintenanceOdometerDecision } from './service-plan.js';

/** Editable fields as received (cost as an LKR string, dates YYYY-MM-DD). */
export interface MaintenanceEditInput {
  maintenanceType?: MaintenanceType;
  description?: string;
  serviceProvider?: string | null;
  cost?: string | null;
  nextServiceDate?: string | null;
  nextServiceOdometerKm?: number | null;
  notes?: string | null;
}

export interface NewMaintenanceInput extends MaintenanceEditInput {
  maintenanceType: MaintenanceType;
  description: string;
  /** ISO date-time; defaults to now. */
  performedAt?: string;
  odometerKm?: number;
}

export interface MaintenanceRecorded {
  record: MaintenanceRecord;
  vehicle: VehicleView;
  /** Whether the record's km became an odometer reading. */
  odometerRecorded: boolean;
}

/** Allowed clock skew for "now" timestamps sent by a client. */
const FUTURE_TOLERANCE_MS = 5 * 60 * 1000;

/**
 * Maintenance history of tenant-owned vehicles (day-to-day work: every role
 * with VEHICLES_OPERATE, on vehicles of branches they work in). Rules:
 * - records are history: never deleted; performedAt and odometerKm are
 *   fixed after creation (odometer mistakes go through a correction);
 * - a record's km becomes a MAINTENANCE odometer reading only when it is
 *   the latest reading; backdated km stay on the record; a "latest" km
 *   below the current odometer is rejected;
 * - records never change the vehicle status; service warnings never block.
 * Writes lock the vehicle row and are audited in the same transaction.
 */
@Injectable()
export class VehicleMaintenanceService {
  constructor(
    @Inject(MAINTENANCE_REPOSITORY)
    private readonly records: MaintenanceRepository,
    @Inject(VEHICLE_REPOSITORY) private readonly vehicleRepo: VehicleRepository,
    private readonly vehicles: VehiclesService,
    private readonly audit: TenantAuditService,
    private readonly tx: TransactionManager,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async list(
    actor: AuthenticatedTenantUser,
    vehicleId: string,
    filter: { maintenanceType?: MaintenanceType },
    page: { page: number; pageSize: number },
  ): Promise<{ items: MaintenanceRecord[]; total: number }> {
    await this.vehicles.findVisible(actor, vehicleId);
    return this.records.list(actor.tenantId, vehicleId, filter, page);
  }

  async record(
    actor: AuthenticatedTenantUser,
    vehicleId: string,
    input: NewMaintenanceInput,
    meta: RequestMeta,
  ): Promise<MaintenanceRecorded> {
    const now = this.clock.now();
    const performedAt = input.performedAt ? new Date(input.performedAt) : now;
    if (performedAt.getTime() > now.getTime() + FUTURE_TOLERANCE_MS) {
      throw new AppError(
        'BAD_REQUEST',
        'MAINTENANCE_IN_FUTURE',
        'Record maintenance after it was done; it cannot be dated in the future',
      );
    }
    const editable = parseEditable(input) as MaintenanceEditable;
    const odometerKm = input.odometerKm ?? null;
    assertNextService({ ...editable, performedAt, odometerKm });
    return this.tx.run(async () => {
      const vehicle = await this.lockMaintainable(actor, vehicleId);
      const latest = await this.vehicleRepo.latestOdometerReading(
        actor.tenantId,
        vehicleId,
      );
      const decision = maintenanceOdometerDecision({
        odometerKm,
        performedAt,
        currentOdometerKm: vehicle.currentOdometerKm,
        latestReadingAt: latest?.recordedAt ?? null,
      });
      if (decision === 'DECREASE') {
        throw new AppError(
          'CONFLICT',
          'ODOMETER_DECREASE',
          `The odometer cannot go below the current ${vehicle.currentOdometerKm} km; record a correction instead`,
        );
      }
      const record = await this.records.create({
        ...editable,
        tenantId: actor.tenantId,
        vehicleId,
        performedAt,
        odometerKm,
        recordedByTenantUserId: actor.id,
      });
      const odometerRecorded = decision === 'RECORD';
      if (odometerRecorded) {
        await this.vehicleRepo.recordOdometer({
          tenantId: actor.tenantId,
          vehicleId,
          readingKm: odometerKm!,
          recordedAt: performedAt,
          sourceType: OdometerSource.MAINTENANCE,
          sourceId: record.id,
          recordedByTenantUserId: actor.id,
          notes: null,
        });
      }
      await this.audited(
        actor,
        vehicle,
        TenantAuditAction.VEHICLE_MAINTENANCE_RECORDED,
        meta,
        {
          maintenanceRecordId: record.id,
          ...recordMetadata(record),
          odometerRecorded,
        },
      );
      return {
        record,
        vehicle: await this.vehicles.view(actor, await this.reload(vehicle)),
        odometerRecorded,
      };
    });
  }

  /** Editable fields only; performedAt and odometerKm never change. */
  async update(
    actor: AuthenticatedTenantUser,
    vehicleId: string,
    recordId: string,
    input: MaintenanceEditInput,
    meta: RequestMeta,
  ): Promise<{ record: MaintenanceRecord; vehicle: VehicleView }> {
    const change = parseEditable(input);
    return this.tx.run(async () => {
      const vehicle = await this.lockMaintainable(actor, vehicleId);
      const current = await this.records.findById(
        actor.tenantId,
        vehicleId,
        recordId,
      );
      if (!current) {
        throw new AppError(
          'NOT_FOUND',
          'MAINTENANCE_RECORD_NOT_FOUND',
          'Maintenance record not found',
        );
      }
      assertNextService({ ...current, ...change });
      const changes = diff(
        recordMetadata(current),
        recordMetadata({ ...current, ...change }),
      );
      let record = current;
      if (Object.keys(changes).length > 0) {
        record = await this.records.update(actor.tenantId, recordId, change);
        await this.audited(
          actor,
          vehicle,
          TenantAuditAction.VEHICLE_MAINTENANCE_UPDATED,
          meta,
          { maintenanceRecordId: recordId, changes },
        );
      }
      return { record, vehicle: await this.vehicles.view(actor, vehicle) };
    });
  }

  /** Day-to-day work rules, plus: maintenance is for the school's own fleet. */
  private async lockMaintainable(
    actor: AuthenticatedTenantUser,
    vehicleId: string,
  ): Promise<Vehicle> {
    const vehicle = await this.vehicles.lockWorkable(actor, vehicleId);
    if (vehicle.ownershipType !== VehicleOwnershipType.TENANT_OWNED) {
      throw new AppError(
        'CONFLICT',
        'VEHICLE_NOT_TENANT_OWNED',
        "Maintenance is recorded for the school's own vehicles only",
      );
    }
    return vehicle;
  }

  private async reload(vehicle: Vehicle): Promise<Vehicle> {
    return (await this.vehicleRepo.findById(vehicle.tenantId, vehicle.id))!;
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

function parseEditable(
  input: MaintenanceEditInput,
): Partial<MaintenanceEditable> {
  const change: Partial<MaintenanceEditable> = {};
  if (input.maintenanceType != null) {
    change.maintenanceType = input.maintenanceType;
  }
  if (input.description != null) change.description = input.description;
  if (input.serviceProvider !== undefined) {
    change.serviceProvider = blankToNull(input.serviceProvider);
  }
  if (input.cost !== undefined) {
    change.cost = input.cost === null ? null : normalizeLkrAmount(input.cost);
  }
  if (input.nextServiceDate !== undefined) {
    change.nextServiceDate =
      input.nextServiceDate === null ? null : parseDate(input.nextServiceDate);
  }
  if (input.nextServiceOdometerKm !== undefined) {
    change.nextServiceOdometerKm = input.nextServiceOdometerKm;
  }
  if (input.notes !== undefined) change.notes = blankToNull(input.notes);
  return change;
}

/** The next service lies after this one, in time and in km. */
function assertNextService(record: {
  performedAt: Date;
  odometerKm: number | null;
  nextServiceDate?: Date | null;
  nextServiceOdometerKm?: number | null;
}): void {
  // Calendar day of the maintenance in the school's time zone.
  const performedOn = businessToday(record.performedAt);
  if (
    record.nextServiceDate &&
    record.nextServiceDate.getTime() <= performedOn.getTime()
  ) {
    throw new AppError(
      'BAD_REQUEST',
      'INVALID_NEXT_SERVICE',
      'The next service date must be after the maintenance date',
    );
  }
  if (
    record.nextServiceOdometerKm != null &&
    record.odometerKm !== null &&
    record.nextServiceOdometerKm <= record.odometerKm
  ) {
    throw new AppError(
      'BAD_REQUEST',
      'INVALID_NEXT_SERVICE',
      'The next service km must be above the km at this maintenance',
    );
  }
}

function parseDate(value: string): Date {
  try {
    return parseIsoDate(value);
  } catch {
    throw new AppError(
      'BAD_REQUEST',
      'INVALID_DATE',
      'nextServiceDate must be a valid YYYY-MM-DD date',
    );
  }
}

function blankToNull(value: string | null): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

type Scalar = string | number | null;

function recordMetadata(
  record: MaintenanceEditable & {
    odometerKm: number | null;
    performedAt: Date;
  },
): Record<string, Scalar> {
  return {
    maintenanceType: record.maintenanceType,
    performedAt: record.performedAt.toISOString(),
    odometerKm: record.odometerKm,
    description: record.description,
    serviceProvider: record.serviceProvider,
    cost: record.cost,
    nextServiceDate: record.nextServiceDate
      ? toIsoDate(record.nextServiceDate)
      : null,
    nextServiceOdometerKm: record.nextServiceOdometerKm,
    notes: record.notes,
  };
}

function diff(
  before: Record<string, Scalar>,
  after: Record<string, Scalar>,
): Record<string, { from: Scalar; to: Scalar }> {
  const changes: Record<string, { from: Scalar; to: Scalar }> = {};
  for (const key of Object.keys(before)) {
    if (before[key] !== after[key]) {
      changes[key] = { from: before[key]!, to: after[key]! };
    }
  }
  return changes;
}
