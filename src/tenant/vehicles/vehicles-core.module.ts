import { Module } from '@nestjs/common';
import { BranchProfileCoreModule } from '../branches/profile/branch-profile-core.module.js';
import { PrismaVehicleBookingRepository } from './availability/infra/prisma-vehicle-booking.repository.js';
import { VEHICLE_BOOKING_REPOSITORY } from './availability/interfaces/vehicle-booking.repository.js';
import { VehicleAvailabilityService } from './availability/vehicle-availability.service.js';
import { PrismaVehicleRepository } from './infra/prisma-vehicle.repository.js';
import { PrismaMaintenanceRepository } from './maintenance/infra/prisma-maintenance.repository.js';
import { MAINTENANCE_REPOSITORY } from './maintenance/interfaces/maintenance.repository.js';
import { VEHICLE_REPOSITORY } from './interfaces/vehicle.repository.js';
import { VehicleCapabilityService } from './vehicle-capability.service.js';

/**
 * Vehicle building blocks for the vehicle endpoints and (later) training:
 * persistence, the availability timeline (loans/rentals) and the "usable
 * here" gate.
 */
@Module({
  imports: [BranchProfileCoreModule],
  providers: [
    VehicleCapabilityService,
    VehicleAvailabilityService,
    { provide: VEHICLE_REPOSITORY, useClass: PrismaVehicleRepository },
    { provide: MAINTENANCE_REPOSITORY, useClass: PrismaMaintenanceRepository },
    {
      provide: VEHICLE_BOOKING_REPOSITORY,
      useClass: PrismaVehicleBookingRepository,
    },
  ],
  exports: [
    VehicleCapabilityService,
    VehicleAvailabilityService,
    VEHICLE_REPOSITORY,
    MAINTENANCE_REPOSITORY,
    BranchProfileCoreModule,
  ],
})
export class VehiclesCoreModule {}
