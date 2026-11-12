import { Module } from '@nestjs/common';
import { EntitlementsModule } from '../../platform/entitlements/entitlements.module.js';
import { TenantAuditModule } from '../audit/tenant-audit.module.js';
import { TenantAuthCoreModule } from '../auth/tenant-auth-core.module.js';
import { BranchesCoreModule } from '../branches/branches-core.module.js';
import { TenantContextModule } from '../context/tenant-context.module.js';
import { VehicleMaintenanceController } from './maintenance/vehicle-maintenance.controller.js';
import { VehicleMaintenanceService } from './maintenance/vehicle-maintenance.service.js';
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
  controllers: [VehiclesController, VehicleMaintenanceController],
  providers: [VehiclesService, VehicleMaintenanceService],
})
export class VehiclesModule {}
