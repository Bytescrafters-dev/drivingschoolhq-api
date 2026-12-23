import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../../common/clock/clock.js';
import { AppError } from '../../../common/errors/app-error.js';
import type { RequestMeta } from '../../../common/http/request-meta.js';
import { normalizeLkrAmount } from '../../../common/money/lkr.js';
import {
  OdometerSource,
  RentalRateType,
  type VehicleBookingStatus,
  VehicleOwnershipType,
  VehicleStatus,
} from '../../../generated/prisma/enums.js';
import { TransactionManager } from '../../../prisma/transaction-manager.js';
import {
  TenantAuditAction,
  TenantAuditTarget,
} from '../../audit/common/tenant-audit-action.js';
import { TenantAuditService } from '../../audit/tenant-audit.service.js';
import type { AuthenticatedTenantUser } from '../../auth/interfaces/authenticated-tenant-user.js';
import { viewerOf } from '../../branches/branch-access.service.js';
import {
  BRANCH_REPOSITORY,
  type BranchRepository,
} from '../../branches/interfaces/branch.repository.js';
import type { WorkingBranch } from '../../branches/interfaces/working-branch.js';
import { TenantPermission } from '../../permissions/tenant-permission.js';
import { tenantRoleHasPermissions } from '../../permissions/tenant-role-permissions.js';
import {
  assertCanHandOver,
  assertCanReturn,
  assertCancellable,
  assertEditable,
  assertPlannedPeriod,
  blankToNull,
  eventTime,
} from '../availability/booking-lifecycle.js';
import {
  bookingFlags,
  type BookingFlags,
  isOpen,
  occupiedPeriod,
} from '../availability/booking-period.js';
import { distanceOf } from '../availability/interfaces/booking-record.response.js';
import { VehicleAvailabilityService } from '../availability/vehicle-availability.service.js';
import type { HandoverInput } from '../loans/vehicle-loans.service.js';
import {
  VEHICLE_REPOSITORY,
  type Vehicle,
  type VehicleRepository,
} from '../interfaces/vehicle.repository.js';
import { VehiclesService } from '../vehicles.service.js';
import {
  type RentalOutChange,
  VEHICLE_RENTAL_OUT_REPOSITORY,
  type VehicleRentalOut,
  type VehicleRentalOutRepository,
} from './interfaces/vehicle-rental-out.repository.js';
import {
  displayCharge,
  parseRate,
  rentalCharge,
  returnCharge,
} from '../availability/rental-pricing.js';

/** Fields as received (amounts as LKR strings, times ISO). */
export interface RentalOutInput {
  renterName: string;
  renterPhone?: string | null;
  renterReference?: string | null;
  startsAt: string;
  endsAt: string;
  rateType: RentalRateType;
  rateAmount?: string | null;
  notes?: string | null;
}

export type RentalOutChangeInput = Partial<RentalOutInput>;

export interface RentalReturnInput extends HandoverInput {
  /** Overrides the computed charge (LKR string). */
  finalAmount?: string;
}

/** A rental as seen by a particular actor. */
export interface RentalOutView extends BookingFlags {
  rental: VehicleRentalOut;
  distanceKm: number | null;
  /** What the rate gives for the actual period/distance (once returned). */
  computedFinalAmount: string | null;
  canManage: boolean;
  canOperate: boolean;
}

/**
 * Rentals-out: one of the school's own vehicles rented to an outside party.
 * The agreement (renter, period, rate, estimate, final amount) is the
 * commercial source of truth; there are no payments or accounting yet.
 * - everything happens on the home branch's side: booking, edits and
 *   cancellation need VEHICLES_MANAGE, handover and return VEHICLES_OPERATE;
 * - while ACTIVE no branch can use the vehicle;
 * - the estimate follows the planned period; on return the final amount is
 *   computed from the actual period/distance unless overridden (audited);
 * - handover/return record RENTAL_OUT_HANDOVER/RETURN odometer readings;
 * - open rentals never overlap another loan or rental of the vehicle.
 * Lock order: vehicle → branch.
 */
@Injectable()
export class VehicleRentalsOutService {
  constructor(
    @Inject(VEHICLE_RENTAL_OUT_REPOSITORY)
    private readonly rentals: VehicleRentalOutRepository,
    @Inject(BRANCH_REPOSITORY) private readonly branches: BranchRepository,
    @Inject(VEHICLE_REPOSITORY) private readonly vehicleRepo: VehicleRepository,
    private readonly vehicles: VehiclesService,
    private readonly availability: VehicleAvailabilityService,
    private readonly audit: TenantAuditService,
    private readonly tx: TransactionManager,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** Rentals booked by the working branch. */
  async list(
    actor: AuthenticatedTenantUser,
    branch: WorkingBranch,
    filter: { status?: VehicleBookingStatus },
    page: { page: number; pageSize: number },
  ): Promise<{ items: RentalOutView[]; total: number }> {
    const { items, total } = await this.rentals.listForBranch(
      actor.tenantId,
      branch.id,
      filter,
      page,
    );
    const sides = await this.sidesOf(actor);
    return { items: items.map((r) => this.view(actor, r, sides)), total };
  }

  async get(
    actor: AuthenticatedTenantUser,
    id: string,
  ): Promise<RentalOutView> {
    const rental = await this.rentals.findById(actor.tenantId, id);
    const sides = await this.sidesOf(actor);
    if (!rental || !sides.has(rental.homeBranch.id)) throw rentalNotFound();
    return this.view(actor, rental, sides);
  }

  async book(
    actor: AuthenticatedTenantUser,
    vehicleId: string,
    input: RentalOutInput,
    meta: RequestMeta,
  ): Promise<RentalOutView> {
    const period = {
      startsAt: new Date(input.startsAt),
      endsAt: new Date(input.endsAt),
    };
    assertPlannedPeriod(period, this.clock.now());
    const rateAmount = parseRate(input.rateType, input.rateAmount);
    return this.tx.run(async () => {
      const vehicle = await this.vehicles.lockWorkable(actor, vehicleId);
      if (vehicle.ownershipType !== VehicleOwnershipType.TENANT_OWNED) {
        throw new AppError(
          'CONFLICT',
          'VEHICLE_NOT_TENANT_OWNED',
          "Only the school's own vehicles can be rented out",
        );
      }
      await this.availability.assertFree(actor.tenantId, vehicleId, period);
      const rental = await this.availability.keepingTraining(vehicle, () =>
        this.rentals.create({
          tenantId: actor.tenantId,
          vehicleId,
          homeBranchId: vehicle.homeBranchId!,
          renterName: input.renterName.trim(),
          renterPhone: blankToNull(input.renterPhone),
          renterReference: blankToNull(input.renterReference),
          startsAt: period.startsAt,
          endsAt: period.endsAt,
          rateType: input.rateType,
          rateAmount,
          estimatedAmount: rentalCharge(
            input.rateType,
            rateAmount,
            period,
            null,
          ),
          notes: blankToNull(input.notes),
          createdByTenantUserId: actor.id,
        }),
      );
      await this.audited(
        actor,
        rental,
        TenantAuditAction.VEHICLE_RENTAL_OUT_BOOKED,
        meta,
        termsMetadata(rental),
      );
      return this.view(actor, rental, await this.sidesOf(actor));
    });
  }

  /** Renter, period, rate and notes; once handed over the start is fixed. */
  async update(
    actor: AuthenticatedTenantUser,
    id: string,
    input: RentalOutChangeInput,
    meta: RequestMeta,
  ): Promise<RentalOutView> {
    return this.tx.run(async () => {
      const { rental, vehicle } = await this.lockRental(actor, id);
      const change = parseChange(input);
      assertEditable(rental, change);
      const next = { ...rental, ...change };
      if (input.rateType != null || input.rateAmount != null) {
        // A new paid rate keeps the old amount unless one is given; moving
        // to or from FREE needs (or drops) the amount.
        const rateType = input.rateType ?? rental.rateType;
        const keepAmount =
          rateType !== RentalRateType.FREE &&
          rental.rateType !== RentalRateType.FREE;
        next.rateType = rateType;
        next.rateAmount = parseRate(
          rateType,
          input.rateAmount ?? (keepAmount ? rental.rateAmount : null),
        );
      }
      const periodChanged =
        next.startsAt.getTime() !== rental.startsAt.getTime() ||
        next.endsAt.getTime() !== rental.endsAt.getTime();
      if (periodChanged) {
        const now = this.clock.now();
        assertPlannedPeriod(next, now);
        await this.availability.assertFree(
          actor.tenantId,
          rental.vehicleId,
          occupiedPeriod(next, now),
          rental.id,
        );
      }
      next.estimatedAmount = rentalCharge(
        next.rateType,
        next.rateAmount,
        next,
        null,
      );
      const changes = diff(termsMetadata(rental), termsMetadata(next));
      if (Object.keys(changes).length === 0) {
        return this.view(actor, rental, await this.sidesOf(actor));
      }
      const updated = await this.availability.keepingTraining(vehicle, () =>
        this.rentals.update(actor.tenantId, id, {
          renterName: next.renterName,
          renterPhone: next.renterPhone,
          renterReference: next.renterReference,
          startsAt: next.startsAt,
          endsAt: next.endsAt,
          rateType: next.rateType,
          rateAmount: next.rateAmount,
          estimatedAmount: next.estimatedAmount,
          notes: next.notes,
        }),
      );
      await this.audited(
        actor,
        updated,
        TenantAuditAction.VEHICLE_RENTAL_OUT_UPDATED,
        meta,
        { changes },
      );
      return this.view(actor, updated, await this.sidesOf(actor));
    });
  }

  async handOver(
    actor: AuthenticatedTenantUser,
    id: string,
    input: HandoverInput,
    meta: RequestMeta,
  ): Promise<RentalOutView> {
    const now = this.clock.now();
    const at = eventTime(input.at, now);
    return this.tx.run(async () => {
      const { rental, vehicle } = await this.lockRental(actor, id);
      assertCanHandOver(rental, at);
      await this.availability.assertNotInTraining(actor.tenantId, vehicle.id);
      if (vehicle.status !== VehicleStatus.ACTIVE) {
        throw new AppError(
          'CONFLICT',
          'VEHICLE_NOT_USABLE',
          'Set the vehicle back to Active before handing it over',
        );
      }
      await this.availability.assertNotHandedOver(
        actor.tenantId,
        vehicle.id,
        rental.id,
      );
      await this.availability.assertFree(
        actor.tenantId,
        vehicle.id,
        occupiedPeriod({ ...rental, status: 'ACTIVE', handedOverAt: at }, now),
        rental.id,
      );
      await this.vehicles.recordReading(vehicle, {
        readingKm: input.odometerKm,
        recordedAt: at,
        sourceType: OdometerSource.RENTAL_OUT_HANDOVER,
        sourceId: rental.id,
        recordedByTenantUserId: actor.id,
        notes: null,
      });
      const updated = await this.availability.keepingTraining(vehicle, () =>
        this.rentals.handOver(actor.tenantId, id, {
          handedOverAt: at,
          handoverOdometerKm: input.odometerKm,
          handedOverByTenantUserId: actor.id,
          ...(input.notes !== undefined
            ? { notes: blankToNull(input.notes) }
            : {}),
        }),
      );
      await this.audited(
        actor,
        updated,
        TenantAuditAction.VEHICLE_RENTAL_OUT_HANDED_OVER,
        meta,
        { handedOverAt: at.toISOString(), odometerKm: input.odometerKm },
      );
      return this.view(actor, updated, await this.sidesOf(actor));
    });
  }

  /** Back from the renter: COMPLETED with the final amount. */
  async return(
    actor: AuthenticatedTenantUser,
    id: string,
    input: RentalReturnInput,
    meta: RequestMeta,
  ): Promise<RentalOutView> {
    const at = eventTime(input.at, this.clock.now());
    const override =
      input.finalAmount !== undefined
        ? normalizeLkrAmount(input.finalAmount)
        : null;
    return this.tx.run(async () => {
      const { rental, vehicle } = await this.lockRental(actor, id);
      assertCanReturn(rental, at);
      await this.availability.assertNotInTraining(actor.tenantId, vehicle.id);
      await this.vehicles.recordReading(
        vehicle,
        {
          readingKm: input.odometerKm,
          recordedAt: at,
          sourceType: OdometerSource.RENTAL_OUT_RETURN,
          sourceId: rental.id,
          recordedByTenantUserId: actor.id,
          notes: null,
        },
        rental.handoverOdometerKm,
      );
      const distanceKm = input.odometerKm - rental.handoverOdometerKm!;
      const { computed, finalAmount } = returnCharge(
        { ...rental, returnedAt: at, returnOdometerKm: input.odometerKm },
        override,
      );
      const updated = await this.rentals.markReturned(actor.tenantId, id, {
        returnedAt: at,
        returnOdometerKm: input.odometerKm,
        returnedByTenantUserId: actor.id,
        finalAmount,
        ...(input.notes !== undefined
          ? { notes: blankToNull(input.notes) }
          : {}),
      });
      await this.audited(
        actor,
        updated,
        TenantAuditAction.VEHICLE_RENTAL_OUT_RETURNED,
        meta,
        {
          returnedAt: at.toISOString(),
          odometerKm: input.odometerKm,
          distanceKm,
          computedAmount: computed,
          finalAmount: updated.finalAmount,
          overridden: override !== null && override !== computed,
        },
      );
      return this.view(actor, updated, await this.sidesOf(actor));
    });
  }

  async cancel(
    actor: AuthenticatedTenantUser,
    id: string,
    reason: string | null | undefined,
    meta: RequestMeta,
  ): Promise<RentalOutView> {
    return this.tx.run(async () => {
      const { rental, vehicle } = await this.lockRental(actor, id);
      assertCancellable(rental);
      const updated = await this.availability.keepingTraining(vehicle, () =>
        this.rentals.cancel(actor.tenantId, id, {
          cancelledAt: this.clock.now(),
          cancelReason: blankToNull(reason),
          cancelledByTenantUserId: actor.id,
        }),
      );
      await this.audited(
        actor,
        updated,
        TenantAuditAction.VEHICLE_RENTAL_OUT_CANCELLED,
        meta,
        { reason: updated.cancelReason },
      );
      return this.view(actor, updated, await this.sidesOf(actor));
    });
  }

  /**
   * Locks the rental's vehicle, then reads the rental. Only staff of the
   * lending branch see it (permissions decide what they may do).
   */
  private async lockRental(
    actor: AuthenticatedTenantUser,
    id: string,
  ): Promise<{ rental: VehicleRentalOut; vehicle: Vehicle }> {
    const found = await this.rentals.findById(actor.tenantId, id);
    if (!found || !(await this.sidesOf(actor)).has(found.homeBranch.id)) {
      throw rentalNotFound();
    }
    const vehicle = (await this.vehicleRepo.lockById(
      actor.tenantId,
      found.vehicleId,
    ))!;
    // Re-read under the vehicle lock: the rental may have moved on meanwhile.
    const rental = (await this.rentals.findById(actor.tenantId, id))!;
    return { rental, vehicle };
  }

  private async sidesOf(actor: AuthenticatedTenantUser): Promise<Set<string>> {
    const branches = await this.branches.listAccessible(viewerOf(actor), {
      includeClosed: true,
    });
    return new Set(branches.map((b) => b.id));
  }

  private view(
    actor: AuthenticatedTenantUser,
    rental: VehicleRentalOut,
    sides: Set<string>,
  ): RentalOutView {
    const open = isOpen(rental);
    const atHome = sides.has(rental.homeBranch.id);
    const distanceKm = distanceOf(rental);
    return {
      rental,
      ...bookingFlags(rental, this.clock.now()),
      distanceKm,
      computedFinalAmount: displayCharge(rental),
      canManage:
        open &&
        atHome &&
        tenantRoleHasPermissions(actor.role, [
          TenantPermission.VEHICLES_MANAGE,
        ]),
      canOperate:
        open &&
        atHome &&
        tenantRoleHasPermissions(actor.role, [
          TenantPermission.VEHICLES_OPERATE,
        ]),
    };
  }

  private audited(
    actor: AuthenticatedTenantUser,
    rental: VehicleRentalOut,
    action: TenantAuditAction,
    meta: RequestMeta,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    return this.audit.record({
      tenantId: actor.tenantId,
      actorTenantUserId: actor.id,
      action,
      target: { type: TenantAuditTarget.VEHICLE, id: rental.vehicleId },
      branchId: rental.homeBranch.id,
      metadata: {
        registrationNumber: rental.vehicle.registrationNumber,
        rentalOutId: rental.id,
        renterName: rental.renterName,
        ...metadata,
      },
      meta,
    });
  }
}

function parseChange(input: RentalOutChangeInput): RentalOutChange {
  const change: RentalOutChange = {};
  if (input.renterName != null) change.renterName = input.renterName.trim();
  if (input.renterPhone !== undefined) {
    change.renterPhone = blankToNull(input.renterPhone);
  }
  if (input.renterReference !== undefined) {
    change.renterReference = blankToNull(input.renterReference);
  }
  if (input.startsAt != null) change.startsAt = new Date(input.startsAt);
  if (input.endsAt != null) change.endsAt = new Date(input.endsAt);
  if (input.notes !== undefined) change.notes = blankToNull(input.notes);
  return change;
}

function rentalNotFound(): AppError {
  return new AppError('NOT_FOUND', 'RENTAL_OUT_NOT_FOUND', 'Rental not found');
}

type Scalar = string | null;

function termsMetadata(r: {
  renterName: string;
  renterPhone: string | null;
  renterReference: string | null;
  startsAt: Date;
  endsAt: Date;
  rateType: RentalRateType;
  rateAmount: string;
  estimatedAmount: string | null;
  notes: string | null;
}): Record<string, Scalar> {
  return {
    renterName: r.renterName,
    renterPhone: r.renterPhone,
    renterReference: r.renterReference,
    startsAt: r.startsAt.toISOString(),
    endsAt: r.endsAt.toISOString(),
    rateType: r.rateType,
    rateAmount: r.rateAmount,
    estimatedAmount: r.estimatedAmount,
    notes: r.notes,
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
