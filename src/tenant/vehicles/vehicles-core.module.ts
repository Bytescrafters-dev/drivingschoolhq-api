import { Module } from '@nestjs/common';
import { BranchProfileCoreModule } from '../branches/profile/branch-profile-core.module.js';
import { PrismaVehicleRepository } from './infra/prisma-vehicle.repository.js';
import { PrismaMaintenanceRepository } from './maintenance/infra/prisma-maintenance.repository.js';
import { MAINTENANCE_REPOSITORY } from './maintenance/interfaces/maintenance.repository.js';
import { VEHICLE_REPOSITORY } from './interfaces/vehicle.repository.js';
import { VehicleCapabilityService } from './vehicle-capability.service.js';

/**
 * Vehicle building blocks for the vehicle endpoints and (later) loans,
 * rentals, maintenance and training: persistence and the "usable here" gate.
 */
@Module({
  imports: [BranchProfileCoreModule],
  providers: [
    VehicleCapabilityService,
    { provide: VEHICLE_REPOSITORY, useClass: PrismaVehicleRepository },
    { provide: MAINTENANCE_REPOSITORY, useClass: PrismaMaintenanceRepository },
  ],
  exports: [
    VehicleCapabilityService,
    VEHICLE_REPOSITORY,
    MAINTENANCE_REPOSITORY,
    BranchProfileCoreModule,
  ],
})
export class VehiclesCoreModule {}
