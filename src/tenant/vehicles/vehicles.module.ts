import { Module } from '@nestjs/common';
import { EntitlementsModule } from '../../platform/entitlements/entitlements.module.js';
import { TenantAuditModule } from '../audit/tenant-audit.module.js';
import { TenantAuthCoreModule } from '../auth/tenant-auth-core.module.js';
import { BranchesCoreModule } from '../branches/branches-core.module.js';
import { TenantContextModule } from '../context/tenant-context.module.js';
import { PrismaVehicleLoanRepository } from './loans/infra/prisma-vehicle-loan.repository.js';
import { VEHICLE_LOAN_REPOSITORY } from './loans/interfaces/vehicle-loan.repository.js';
import { VehicleLoansController } from './loans/vehicle-loans.controller.js';
import { VehicleLoansService } from './loans/vehicle-loans.service.js';
import { VehicleMaintenanceController } from './maintenance/vehicle-maintenance.controller.js';
import { VehicleMaintenanceService } from './maintenance/vehicle-maintenance.service.js';
import { PrismaVehicleRentalInRepository } from './rentals-in/infra/prisma-vehicle-rental-in.repository.js';
import { VEHICLE_RENTAL_IN_REPOSITORY } from './rentals-in/interfaces/vehicle-rental-in.repository.js';
import { VehicleRentalsInController } from './rentals-in/vehicle-rentals-in.controller.js';
import { VehicleRentalsInService } from './rentals-in/vehicle-rentals-in.service.js';
import { PrismaVehicleRentalOutRepository } from './rentals-out/infra/prisma-vehicle-rental-out.repository.js';
import { VEHICLE_RENTAL_OUT_REPOSITORY } from './rentals-out/interfaces/vehicle-rental-out.repository.js';
import { VehicleRentalsOutController } from './rentals-out/vehicle-rentals-out.controller.js';
import { VehicleRentalsOutService } from './rentals-out/vehicle-rentals-out.service.js';
import { VehicleTrainingCertificatesController } from './training-certificates/vehicle-training-certificates.controller.js';
import { VehicleTrainingCertificatesService } from './training-certificates/vehicle-training-certificates.service.js';
import { VehiclesCoreModule } from './vehicles-core.module.js';
import { VehiclesController } from './vehicles.controller.js';
import { VehiclesService } from './vehicles.service.js';

@Module({
  imports: [
    TenantAuthCoreModule,
    BranchesCoreModule,
    VehiclesCoreModule,
    TenantContextModule,
    TenantAuditModule,
    EntitlementsModule,
  ],
  controllers: [
    VehiclesController,
    VehicleMaintenanceController,
    VehicleTrainingCertificatesController,
    VehicleLoansController,
    VehicleRentalsOutController,
    VehicleRentalsInController,
  ],
  providers: [
    VehiclesService,
    VehicleMaintenanceService,
    VehicleTrainingCertificatesService,
    VehicleLoansService,
    VehicleRentalsOutService,
    VehicleRentalsInService,
    { provide: VEHICLE_LOAN_REPOSITORY, useClass: PrismaVehicleLoanRepository },
    {
      provide: VEHICLE_RENTAL_OUT_REPOSITORY,
      useClass: PrismaVehicleRentalOutRepository,
    },
    {
      provide: VEHICLE_RENTAL_IN_REPOSITORY,
      useClass: PrismaVehicleRentalInRepository,
    },
  ],
})
export class VehiclesModule {}
