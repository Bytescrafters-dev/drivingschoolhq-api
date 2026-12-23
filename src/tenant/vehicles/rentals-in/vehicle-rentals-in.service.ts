import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../../common/clock/clock.js';
import { AppError } from '../../../common/errors/app-error.js';
import type { RequestMeta } from '../../../common/http/request-meta.js';
import { normalizeLkrAmount } from '../../../common/money/lkr.js';
import {
  BranchStatus,
  OdometerSource,
  RentalRateType,
  type TransmissionType,
  type VehicleBookingStatus,
  VehicleOwnershipType,
  VehicleStatus,
} from '../../../generated/prisma/enums.js';
import { TransactionManager } from '../../../prisma/transaction-manager.js';
import { VehicleClassCatalogService } from '../../../reference-data/vehicle-classes/vehicle-class-catalog.service.js';
import {
  TenantAuditAction,
  TenantAuditTarget,
} from '../../audit/common/tenant-audit-action.js';
import { TenantAuditService } from '../../audit/tenant-audit.service.js';
import type { AuthenticatedTenantUser } from '../../auth/interfaces/authenticated-tenant-user.js';
import { viewerOf } from '../../branches/branch-access.service.js';
import {
  BRANCH_REPOSITORY,
  type Branch,
  type BranchRepository,
} from '../../branches/interfaces/branch.repository.js';
import type { WorkingBranch } from '../../branches/interfaces/working-branch.js';
import { BranchCapabilityService } from '../../branches/profile/branch-capability.service.js';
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
import {
  displayCharge,
  parseRate,
  rentalCharge,
  returnCharge,
} from '../availability/rental-pricing.js';
import { VehicleAvailabilityService } from '../availability/vehicle-availability.service.js';
import {
  VEHICLE_REPOSITORY,
  type Vehicle,
  type VehicleRepository,
} from '../interfaces/vehicle.repository.js';
import type { HandoverInput } from '../loans/vehicle-loans.service.js';
import { parseRegistrationNumber } from '../registration-number.js';
import type { RentalReturnInput } from '../rentals-out/vehicle-rentals-out.service.js';
import { VehiclesService } from '../vehicles.service.js';
import {
  type RentalInChange,
  VEHICLE_RENTAL_IN_REPOSITORY,
  type VehicleRentalIn,
  type VehicleRentalInRepository,
} from './interfaces/vehicle-rental-in.repository.js';

/** The rented vehicle as entered on the booking form. */
export interface RentedVehicleInput {
  registrationNumber: string;
  vehicleClass: string;
  make: string;
  model: string;
  year?: number | null;
  transmission?: TransmissionType | null;
  hasDualControls?: boolean;
}

export interface RentalInInput {
  vehicle: RentedVehicleInput;
  provider: string;
  providerContact?: string | null;
  /** ISO date-times. */
  startsAt: string;
  endsAt: string;
  rateType: RentalRateType;
  rateAmount?: string | null;
  notes?: string | null;
}

export type RentalInChangeInput = Partial<Omit<RentalInInput, 'vehicle'>>;

/** A rental-in as seen by a particular actor. */
export interface RentalInView extends BookingFlags {
  rental: VehicleRentalIn;
  distanceKm: number | null;
  /** What the rate gives for the actual period/distance (once returned). */
  computedFinalAmount: string | null;
  canManage: boolean;
  canOperate: boolean;
}

/**
 * Rentals-in: a branch rents an outside vehicle from a third party (e.g. a
 * bus for class D). The vehicle is an EXTERNAL `Vehicle` without a home
 * branch, reused across rentals by registration number and never counted
 * toward MAX_VEHICLES; the rental is the commercial record (no payments).
 * - everything happens at the renting branch: booking, edits and cancelling
 *   need VEHICLES_MANAGE, handover and return VEHICLES_OPERATE;
 * - the branch must offer the vehicle's class (checked again at handover);
 * - one physical vehicle is never in two overlapping rentals, even for
 *   different branches;
 * - handover and return record RENTAL_IN_HANDOVER/RETURN odometer readings
 *   (required); the final amount is computed from the actual period and
 *   distance unless overridden (audited).
 * Lock order: vehicle (found, or newly inserted) → branch.
 */
@Injectable()
export class VehicleRentalsInService {
  constructor(
    @Inject(VEHICLE_RENTAL_IN_REPOSITORY)
    private readonly rentals: VehicleRentalInRepository,
    @Inject(BRANCH_REPOSITORY) private readonly branches: BranchRepository,
    @Inject(VEHICLE_REPOSITORY) private readonly vehicleRepo: VehicleRepository,
    private readonly vehicles: VehiclesService,
    private readonly availability: VehicleAvailabilityService,
    private readonly branchCapability: BranchCapabilityService,
    private readonly catalog: VehicleClassCatalogService,
    private readonly audit: TenantAuditService,
    private readonly tx: TransactionManager,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** Rentals of the working branch. */
  async list(
    actor: AuthenticatedTenantUser,
    branch: WorkingBranch,
    filter: { status?: VehicleBookingStatus },
    page: { page: number; pageSize: number },
  ): Promise<{ items: RentalInView[]; total: number }> {
    const { items, total } = await this.rentals.listForBranch(
      actor.tenantId,
      branch.id,
      filter,
      page,
    );
    const sides = await this.sidesOf(actor);
    return { items: items.map((r) => this.view(actor, r, sides)), total };
  }

  async get(actor: AuthenticatedTenantUser, id: string): Promise<RentalInView> {
    const rental = await this.rentals.findById(actor.tenantId, id);
    const sides = await this.sidesOf(actor);
    if (!rental || !sides.has(rental.branch.id)) throw rentalNotFound();
    return this.view(actor, rental, sides);
  }

  /** Books a rental for the working branch, reusing or creating the vehicle. */
  async book(
    actor: AuthenticatedTenantUser,
    branch: WorkingBranch,
    input: RentalInInput,
    meta: RequestMeta,
  ): Promise<RentalInView> {
    const period = {
      startsAt: new Date(input.startsAt),
      endsAt: new Date(input.endsAt),
    };
    assertPlannedPeriod(period, this.clock.now());
    const rateAmount = parseRate(input.rateType, input.rateAmount);
    const registrationNumber = parseRegistrationNumber(
      input.vehicle.registrationNumber,
    );
    const [vehicleClass] = await this.catalog.resolveCodes([
      input.vehicle.vehicleClass,
    ]);
    return this.tx.run(async () => {
      const vehicle = await this.lockOrCreateVehicle(
        actor,
        branch,
        registrationNumber,
        vehicleClass!.id,
        input.vehicle,
        meta,
      );
      const renting = await this.lockRentingBranch(actor, branch.id);
      await this.branchCapability.assertCanServe(
        actor.tenantId,
        renting.id,
        vehicleClass!.code,
      );
      await this.availability.assertFree(actor.tenantId, vehicle.id, period);
      const rental = await this.availability.keepingTraining(vehicle, () =>
        this.rentals.create({
          tenantId: actor.tenantId,
          vehicleId: vehicle.id,
          branchId: renting.id,
          provider: input.provider.trim(),
          providerContact: blankToNull(input.providerContact),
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
        TenantAuditAction.VEHICLE_RENTAL_IN_BOOKED,
        meta,
        termsMetadata(rental),
      );
      return this.view(actor, rental, await this.sidesOf(actor));
    });
  }

  /** Provider, period, rate and notes; once handed over the start is fixed. */
  async update(
    actor: AuthenticatedTenantUser,
    id: string,
    input: RentalInChangeInput,
    meta: RequestMeta,
  ): Promise<RentalInView> {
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
          provider: next.provider,
          providerContact: next.providerContact,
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
        TenantAuditAction.VEHICLE_RENTAL_IN_UPDATED,
        meta,
        { changes },
      );
      return this.view(actor, updated, await this.sidesOf(actor));
    });
  }

  /** The provider hands the vehicle over: ACTIVE, the branch holds it. */
  async handOver(
    actor: AuthenticatedTenantUser,
    id: string,
    input: HandoverInput,
    meta: RequestMeta,
  ): Promise<RentalInView> {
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
          'Set the vehicle back to Active before taking it over',
        );
      }
      const renting = await this.lockRentingBranch(actor, rental.branch.id);
      // The branch must still offer the class at the moment of use.
      await this.branchCapability.assertCanServe(
        actor.tenantId,
        renting.id,
        rental.vehicle.vehicleClass.code,
      );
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
        sourceType: OdometerSource.RENTAL_IN_HANDOVER,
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
        TenantAuditAction.VEHICLE_RENTAL_IN_HANDED_OVER,
        meta,
        { handedOverAt: at.toISOString(), odometerKm: input.odometerKm },
      );
      return this.view(actor, updated, await this.sidesOf(actor));
    });
  }

  /** Back to the provider: COMPLETED with the final amount. */
  async return(
    actor: AuthenticatedTenantUser,
    id: string,
    input: RentalReturnInput,
    meta: RequestMeta,
  ): Promise<RentalInView> {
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
          sourceType: OdometerSource.RENTAL_IN_RETURN,
          sourceId: rental.id,
          recordedByTenantUserId: actor.id,
          notes: null,
        },
        rental.handoverOdometerKm,
      );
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
        TenantAuditAction.VEHICLE_RENTAL_IN_RETURNED,
        meta,
        {
          returnedAt: at.toISOString(),
          odometerKm: input.odometerKm,
          distanceKm: distanceOf(updated),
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
  ): Promise<RentalInView> {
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
        TenantAuditAction.VEHICLE_RENTAL_IN_CANCELLED,
        meta,
        { reason: updated.cancelReason },
      );
      return this.view(actor, updated, await this.sidesOf(actor));
    });
  }

  /**
   * The rented vehicle by registration number: an existing EXTERNAL vehicle
   * is locked and its details refreshed (its class must match); a school
   * vehicle is refused; otherwise a new EXTERNAL vehicle is created.
   */
  private async lockOrCreateVehicle(
    actor: AuthenticatedTenantUser,
    branch: WorkingBranch,
    registrationNumber: string,
    vehicleClassId: string,
    input: RentedVehicleInput,
    meta: RequestMeta,
  ): Promise<Vehicle> {
    const found = await this.vehicleRepo.findByRegistration(
      actor.tenantId,
      registrationNumber,
    );
    if (!found) {
      return this.createExternal(
        actor,
        branch,
        registrationNumber,
        vehicleClassId,
        input,
        meta,
      );
    }
    if (found.ownershipType === VehicleOwnershipType.TENANT_OWNED) {
      throw new AppError(
        'CONFLICT',
        'REGISTRATION_IS_FLEET_VEHICLE',
        "This registration number belongs to one of the school's own vehicles",
      );
    }
    const vehicle = (await this.vehicleRepo.lockById(
      actor.tenantId,
      found.id,
    ))!;
    if (vehicle.vehicleClassId !== vehicleClassId) {
      throw new AppError(
        'CONFLICT',
        'EXTERNAL_VEHICLE_CLASS_MISMATCH',
        'This vehicle is recorded with another class; correct it on the vehicle first',
      );
    }
    // The latest details the provider gave win, but only those actually sent:
    // an omitted optional field keeps what another branch recorded.
    const sent = {
      make: input.make,
      model: input.model,
      ...(input.year !== undefined ? { year: input.year } : {}),
      ...(input.transmission !== undefined
        ? { transmission: input.transmission }
        : {}),
      ...(input.hasDualControls !== undefined
        ? { hasDualControls: input.hasDualControls }
        : {}),
    };
    const changes: Record<string, { from: unknown; to: unknown }> = {};
    for (const [key, to] of Object.entries(sent)) {
      const from = vehicle[key as keyof typeof sent];
      if (from !== to) changes[key] = { from, to };
    }
    if (Object.keys(changes).length === 0) return vehicle;
    const updated = await this.vehicleRepo.update(
      actor.tenantId,
      vehicle.id,
      sent,
    );
    await this.audit.record({
      tenantId: actor.tenantId,
      actorTenantUserId: actor.id,
      action: TenantAuditAction.VEHICLE_UPDATED,
      target: { type: TenantAuditTarget.VEHICLE, id: vehicle.id },
      branchId: branch.id,
      metadata: {
        registrationNumber,
        changes,
        reason: 'RENTAL_IN_BOOKING',
      },
      meta,
    });
    return updated;
  }

  /** A new EXTERNAL vehicle (status ACTIVE, no home branch), audited. */
  private async createExternal(
    actor: AuthenticatedTenantUser,
    branch: WorkingBranch,
    registrationNumber: string,
    vehicleClassId: string,
    input: RentedVehicleInput,
    meta: RequestMeta,
  ): Promise<Vehicle> {
    const details = {
      make: input.make,
      model: input.model,
      year: input.year ?? null,
      transmission: input.transmission ?? null,
      hasDualControls: input.hasDualControls ?? false,
    };
    let created: Vehicle;
    try {
      created = await this.vehicleRepo.create({
        tenantId: actor.tenantId,
        ownershipType: VehicleOwnershipType.EXTERNAL,
        homeBranchId: null,
        registrationNumber,
        vehicleClassId,
        ...details,
        revenueLicenceNumber: null,
        revenueLicenceExpiresOn: null,
        insuranceProvider: null,
        insurancePolicyNumber: null,
        insuranceExpiresOn: null,
        createdByTenantUserId: actor.id,
      });
    } catch (error) {
      // Another booking created the same vehicle a moment ago (it didn't
      // exist when we looked); retrying will reuse it.
      if (
        error instanceof AppError &&
        error.code === 'VEHICLE_REGISTRATION_TAKEN'
      ) {
        throw new AppError(
          'CONFLICT',
          'CONCURRENT_UPDATE',
          'This vehicle was just added by another booking; please try again',
        );
      }
      throw error;
    }
    await this.audit.record({
      tenantId: actor.tenantId,
      actorTenantUserId: actor.id,
      action: TenantAuditAction.EXTERNAL_VEHICLE_CREATED,
      target: { type: TenantAuditTarget.VEHICLE, id: created.id },
      branchId: branch.id,
      metadata: { registrationNumber, vehicleClassId, ...details },
      meta,
    });
    return created;
  }

  /** The renting branch, locked: one the actor works in, ACTIVE. */
  private async lockRentingBranch(
    actor: AuthenticatedTenantUser,
    branchId: string,
  ): Promise<Branch> {
    const branch = await this.branches.lockAccessible(
      viewerOf(actor),
      branchId,
    );
    if (!branch) {
      throw new AppError('NOT_FOUND', 'BRANCH_NOT_FOUND', 'Branch not found');
    }
    if (branch.status !== BranchStatus.ACTIVE) {
      throw new AppError(
        'CONFLICT',
        'BRANCH_CLOSED',
        'The renting branch is closed',
      );
    }
    return branch;
  }

  /**
   * Locks the rental's vehicle, then reads the rental. Only staff of the
   * renting branch see it (permissions decide what they may do).
   */
  private async lockRental(
    actor: AuthenticatedTenantUser,
    id: string,
  ): Promise<{ rental: VehicleRentalIn; vehicle: Vehicle }> {
    const found = await this.rentals.findById(actor.tenantId, id);
    if (!found || !(await this.sidesOf(actor)).has(found.branch.id)) {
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
    rental: VehicleRentalIn,
    sides: Set<string>,
  ): RentalInView {
    const open = isOpen(rental);
    const atBranch = sides.has(rental.branch.id);
    return {
      rental,
      ...bookingFlags(rental, this.clock.now()),
      distanceKm: distanceOf(rental),
      computedFinalAmount: displayCharge(rental),
      canManage:
        open &&
        atBranch &&
        tenantRoleHasPermissions(actor.role, [
          TenantPermission.VEHICLES_MANAGE,
        ]),
      canOperate:
        open &&
        atBranch &&
        tenantRoleHasPermissions(actor.role, [
          TenantPermission.VEHICLES_OPERATE,
        ]),
    };
  }

  private audited(
    actor: AuthenticatedTenantUser,
    rental: VehicleRentalIn,
    action: TenantAuditAction,
    meta: RequestMeta,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    return this.audit.record({
      tenantId: actor.tenantId,
      actorTenantUserId: actor.id,
      action,
      target: { type: TenantAuditTarget.VEHICLE, id: rental.vehicleId },
      branchId: rental.branch.id,
      metadata: {
        registrationNumber: rental.vehicle.registrationNumber,
        rentalInId: rental.id,
        provider: rental.provider,
        ...metadata,
      },
      meta,
    });
  }
}

function parseChange(input: RentalInChangeInput): RentalInChange {
  const change: RentalInChange = {};
  if (input.provider != null) change.provider = input.provider.trim();
  if (input.providerContact !== undefined) {
    change.providerContact = blankToNull(input.providerContact);
  }
  if (input.startsAt != null) change.startsAt = new Date(input.startsAt);
  if (input.endsAt != null) change.endsAt = new Date(input.endsAt);
  if (input.notes !== undefined) change.notes = blankToNull(input.notes);
  return change;
}

function rentalNotFound(): AppError {
  return new AppError('NOT_FOUND', 'RENTAL_IN_NOT_FOUND', 'Rental not found');
}

type Scalar = string | null;

function termsMetadata(r: {
  provider: string;
  providerContact: string | null;
  startsAt: Date;
  endsAt: Date;
  rateType: RentalRateType;
  rateAmount: string;
  estimatedAmount: string | null;
  notes: string | null;
}): Record<string, Scalar> {
  return {
    provider: r.provider,
    providerContact: r.providerContact,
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
