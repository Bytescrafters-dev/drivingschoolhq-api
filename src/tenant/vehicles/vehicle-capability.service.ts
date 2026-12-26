import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../common/clock/clock.js';
import { AppError } from '../../common/errors/app-error.js';
import { businessToday } from '../../common/time/calendar-date.js';
import { VehicleStatus } from '../../generated/prisma/enums.js';
import { VehicleClassCatalogService } from '../../reference-data/vehicle-classes/vehicle-class-catalog.service.js';
import { BranchCapabilityService } from '../branches/profile/branch-capability.service.js';
import {
  currentHolder,
  heldThroughout,
  holdingBranchId,
  isOpen,
  occupiedPeriod,
  type OpenBooking,
  overlaps,
  type Period,
  trainingPeriod,
  type TrainingUse,
} from './availability/booking-period.js';
import { VehicleAvailabilityService } from './availability/vehicle-availability.service.js';
import {
  VEHICLE_REPOSITORY,
  type Vehicle,
  type VehicleRepository,
} from './interfaces/vehicle.repository.js';
import { evaluateVehicleReadiness } from './vehicle-readiness.js';

/**
 * The gate for putting a vehicle into class-dependent work (training,
 * scheduling): the branch must serve the class, then the vehicle must be of
 * that class, usable, and held by the branch right now: its home branch,
 * or the branch it is on an active loan to (a rented-out vehicle is held by
 * nobody). `assertUsableDuring` is the same gate for a planned period.
 * Compliance expiry never blocks.
 */
@Injectable()
export class VehicleCapabilityService {
  constructor(
    @Inject(VEHICLE_REPOSITORY) private readonly vehicles: VehicleRepository,
    private readonly branches: BranchCapabilityService,
    private readonly catalog: VehicleClassCatalogService,
    private readonly availability: VehicleAvailabilityService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** The caller has already verified access to (tenantId, branchId). */
  async assertUsableAt(
    tenantId: string,
    vehicleId: string,
    branchId: string,
    vehicleClassCode: string,
  ): Promise<void> {
    await this.branches.assertCanServe(tenantId, branchId, vehicleClassCode);
    const [vehicleClass] = await this.catalog.resolveCodes([vehicleClassCode]);
    const vehicle = await this.vehicles.findById(tenantId, vehicleId);
    if (!vehicle) {
      throw new AppError('NOT_FOUND', 'VEHICLE_NOT_FOUND', 'Vehicle not found');
    }
    if (vehicle.vehicleClassId !== vehicleClass!.id) {
      throw new AppError(
        'CONFLICT',
        'VEHICLE_CLASS_MISMATCH',
        `This vehicle is not a class ${vehicleClass!.code} vehicle`,
      );
    }
    const holder = currentHolder(
      await this.availability.open(tenantId, vehicleId),
    );
    if (holder.kind === 'RENTED_OUT') {
      throw new AppError(
        'CONFLICT',
        'VEHICLE_RENTED_OUT',
        'This vehicle is rented out right now',
      );
    }
    if (holdingBranchId(vehicle.homeBranchId, holder) !== branchId) {
      throw new AppError(
        'CONFLICT',
        'VEHICLE_NOT_IN_BRANCH',
        'This vehicle is not available to this branch',
      );
    }
    // The branch offers the class (checked above), so only status can block.
    const readiness = evaluateVehicleReadiness(
      {
        status: vehicle.status,
        classOffered: true,
        revenueLicenceExpiresOn: vehicle.revenueLicenceExpiresOn,
        insuranceExpiresOn: vehicle.insuranceExpiresOn,
      },
      businessToday(this.clock.now()),
    );
    if (!readiness.usable) {
      throw new AppError(
        'CONFLICT',
        'VEHICLE_NOT_USABLE',
        'This vehicle cannot be used right now',
      );
    }
  }

  /**
   * The gate for reserving a vehicle for a future period: right class, not
   * out of service, held by the branch for the whole period and not
   * reserved by another training session. The caller has locked the vehicle.
   */
  async assertUsableDuring(
    vehicle: Vehicle,
    branchId: string,
    vehicleClassId: string,
    period: Period,
    excludeSessionId?: string,
  ): Promise<void> {
    if (vehicle.vehicleClassId !== vehicleClassId) {
      throw new AppError(
        'CONFLICT',
        'VEHICLE_CLASS_MISMATCH',
        'This vehicle is not of the session’s vehicle class',
      );
    }
    if (vehicle.status !== VehicleStatus.ACTIVE) {
      throw new AppError(
        'CONFLICT',
        'VEHICLE_NOT_USABLE',
        'This vehicle cannot be used right now',
        { status: vehicle.status },
      );
    }
    const open = await this.availability.open(vehicle.tenantId, vehicle.id);
    if (
      !heldThroughout(
        vehicle.homeBranchId,
        open,
        branchId,
        period,
        this.clock.now(),
      )
    ) {
      throw new AppError(
        'CONFLICT',
        'VEHICLE_NOT_IN_BRANCH',
        'This branch does not have the vehicle for the whole session time',
      );
    }
    await this.availability.assertFreeForTraining(
      vehicle.tenantId,
      vehicle.id,
      period,
      excludeSessionId,
    );
  }

  /**
   * The gate for naming a school vehicle as an official practical test's
   * vehicle (no reservation, no odometer): right class, not retired, and the
   * branch has it at some time on the trial day (at home, not away all day,
   * or on a loan / rental-in to the branch). Returns it for its registration.
   */
  async assertSelectableForTest(
    tenantId: string,
    vehicleId: string,
    branchId: string,
    vehicleClassId: string,
    day: Period,
  ): Promise<Vehicle> {
    const vehicle = await this.vehicles.findById(tenantId, vehicleId);
    if (!vehicle) {
      throw new AppError('NOT_FOUND', 'VEHICLE_NOT_FOUND', 'Vehicle not found');
    }
    if (vehicle.vehicleClassId !== vehicleClassId) {
      throw new AppError(
        'CONFLICT',
        'VEHICLE_CLASS_MISMATCH',
        'This vehicle is not of the tested vehicle class',
      );
    }
    if (vehicle.status === VehicleStatus.RETIRED) {
      throw new AppError(
        'CONFLICT',
        'VEHICLE_NOT_USABLE',
        'This vehicle is retired',
        { status: vehicle.status },
      );
    }
    const now = this.clock.now();
    const open = (await this.availability.open(tenantId, vehicleId)).filter(
      (b) => isOpen(b),
    );
    const lentToBranch = open.some(
      (b) => b.branchId === branchId && overlaps(day, occupiedPeriod(b, now)),
    );
    const awayAllDay = open.some((b) => {
      const p = occupiedPeriod(b, now);
      return p.startsAt <= day.startsAt && p.endsAt >= day.endsAt;
    });
    if (!lentToBranch && !(vehicle.homeBranchId === branchId && !awayAllDay)) {
      throw new AppError(
        'CONFLICT',
        'VEHICLE_NOT_IN_BRANCH',
        'This branch does not have the vehicle on the trial day',
      );
    }
    return vehicle;
  }

  /** The branch's vehicles of a class, each with why it can't be reserved. */
  async candidatesDuring(
    tenantId: string,
    branchId: string,
    vehicleClassId: string,
    period: Period,
    excludeSessionId?: string,
  ): Promise<{ vehicle: Vehicle; blocker: string | null }[]> {
    const now = this.clock.now();
    const vehicles = await this.vehicles.candidatesForClass(
      tenantId,
      branchId,
      vehicleClassId,
    );
    const ids = vehicles.map((v) => v.id);
    const open = await this.availability.openByVehicle(tenantId, ids);
    const uses = await this.availability.trainingUses(tenantId, ids);
    return vehicles.map((vehicle) => ({
      vehicle,
      blocker: plannedBlocker(
        vehicle,
        { branchId, vehicleClassId, period, excludeSessionId },
        open.get(vehicle.id) ?? [],
        uses,
        now,
      ),
    }));
  }

  /**
   * For several planned sessions at once: why each can't use its vehicle any
   * more (null: it still can). The same rules as `assertUsableDuring`.
   */
  async plannedBlockers(
    tenantId: string,
    sessions: {
      sessionId: string;
      vehicleId: string;
      branchId: string;
      vehicleClassId: string;
      period: Period;
    }[],
  ): Promise<Map<string, string | null>> {
    const now = this.clock.now();
    const ids = [...new Set(sessions.map((s) => s.vehicleId))];
    const vehicles = new Map(
      (await this.vehicles.findByIds(tenantId, ids)).map((v) => [v.id, v]),
    );
    const open = await this.availability.openByVehicle(tenantId, ids);
    const uses = await this.availability.trainingUses(tenantId, ids);
    return new Map(
      sessions.map((s) => {
        const vehicle = vehicles.get(s.vehicleId);
        return [
          s.sessionId,
          vehicle
            ? plannedBlocker(
                vehicle,
                { ...s, excludeSessionId: s.sessionId },
                open.get(s.vehicleId) ?? [],
                uses,
                now,
              )
            : 'VEHICLE_NOT_FOUND',
        ];
      }),
    );
  }
}

function plannedBlocker(
  vehicle: Vehicle,
  plan: {
    branchId: string;
    vehicleClassId: string;
    period: Period;
    excludeSessionId?: string;
  },
  open: readonly OpenBooking[],
  uses: readonly TrainingUse[],
  now: Date,
): string | null {
  if (vehicle.vehicleClassId !== plan.vehicleClassId) {
    return 'VEHICLE_CLASS_MISMATCH';
  }
  if (vehicle.status !== VehicleStatus.ACTIVE) return 'VEHICLE_NOT_USABLE';
  if (
    !heldThroughout(vehicle.homeBranchId, open, plan.branchId, plan.period, now)
  ) {
    return 'VEHICLE_NOT_IN_BRANCH';
  }
  const reserved = uses.some(
    (use) =>
      use.vehicleId === vehicle.id &&
      use.sessionId !== plan.excludeSessionId &&
      overlaps(plan.period, trainingPeriod(use, now)),
  );
  return reserved ? 'VEHICLE_RESERVED_FOR_TRAINING' : null;
}
