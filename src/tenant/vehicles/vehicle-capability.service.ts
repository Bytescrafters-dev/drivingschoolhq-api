import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../common/clock/clock.js';
import { AppError } from '../../common/errors/app-error.js';
import { businessToday } from '../../common/time/calendar-date.js';
import { VehicleClassCatalogService } from '../../reference-data/vehicle-classes/vehicle-class-catalog.service.js';
import { BranchCapabilityService } from '../branches/profile/branch-capability.service.js';
import {
  currentHolder,
  holdingBranchId,
} from './availability/booking-period.js';
import { VehicleAvailabilityService } from './availability/vehicle-availability.service.js';
import {
  VEHICLE_REPOSITORY,
  type VehicleRepository,
} from './interfaces/vehicle.repository.js';
import { evaluateVehicleReadiness } from './vehicle-readiness.js';

/**
 * The gate for putting a vehicle into class-dependent work (training,
 * scheduling): the branch must serve the class, then the vehicle must be of
 * that class, usable, and held by the branch right now: its home branch,
 * or the branch it is on an active loan to (a rented-out vehicle is held by
 * nobody). Future bookings are checked against session times when training
 * arrives. Compliance expiry never blocks.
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
}
