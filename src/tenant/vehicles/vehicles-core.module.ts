import { Module } from '@nestjs/common';
import { BranchProfileCoreModule } from '../branches/profile/branch-profile-core.module.js';
import { PrismaVehicleBookingRepository } from './availability/infra/prisma-vehicle-booking.repository.js';
import { PrismaVehicleTrainingUseRepository } from './availability/infra/prisma-vehicle-training-use.repository.js';
import { VEHICLE_BOOKING_REPOSITORY } from './availability/interfaces/vehicle-booking.repository.js';
import { VEHICLE_TRAINING_USE_REPOSITORY } from './availability/interfaces/vehicle-training-use.repository.js';
import { VehicleAvailabilityService } from './availability/vehicle-availability.service.js';
import { PrismaVehicleRepository } from './infra/prisma-vehicle.repository.js';
import { PrismaMaintenanceRepository } from './maintenance/infra/prisma-maintenance.repository.js';
import { MAINTENANCE_REPOSITORY } from './maintenance/interfaces/maintenance.repository.js';
import { VEHICLE_REPOSITORY } from './interfaces/vehicle.repository.js';
import { PrismaTrainingCertificateRepository } from './training-certificates/infra/prisma-training-certificate.repository.js';
import { TRAINING_CERTIFICATE_REPOSITORY } from './training-certificates/interfaces/training-certificate.repository.js';
import { VehicleCapabilityService } from './vehicle-capability.service.js';
import { VehicleOdometerService } from './vehicle-odometer.service.js';

/**
 * Vehicle building blocks for the vehicle endpoints and practical training:
 * persistence, the availability timeline (loans/rentals and training
 * reservations), the odometer history and the "usable here" gate.
 */
@Module({
  imports: [BranchProfileCoreModule],
  providers: [
    VehicleCapabilityService,
    VehicleAvailabilityService,
    VehicleOdometerService,
    {
      provide: VEHICLE_TRAINING_USE_REPOSITORY,
      useClass: PrismaVehicleTrainingUseRepository,
    },
    { provide: VEHICLE_REPOSITORY, useClass: PrismaVehicleRepository },
    { provide: MAINTENANCE_REPOSITORY, useClass: PrismaMaintenanceRepository },
    {
      provide: TRAINING_CERTIFICATE_REPOSITORY,
      useClass: PrismaTrainingCertificateRepository,
    },
    {
      provide: VEHICLE_BOOKING_REPOSITORY,
      useClass: PrismaVehicleBookingRepository,
    },
  ],
  exports: [
    VehicleCapabilityService,
    VehicleAvailabilityService,
    VehicleOdometerService,
    VEHICLE_REPOSITORY,
    MAINTENANCE_REPOSITORY,
    TRAINING_CERTIFICATE_REPOSITORY,
    BranchProfileCoreModule,
  ],
})
export class VehiclesCoreModule {}
