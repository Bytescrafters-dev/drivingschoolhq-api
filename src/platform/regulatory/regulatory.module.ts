import { Module } from '@nestjs/common';
import { VehicleClassesModule } from '../../reference-data/vehicle-classes/vehicle-classes.module.js';
import { PlatformAuthCoreModule } from '../admin-auth/platform-auth-core.module.js';
import { PlatformAuditModule } from '../audit/platform-audit.module.js';
import { RegulatoryCatalogService } from './regulatory-catalog.service.js';
import { RegulatoryCoreModule } from './regulatory-core.module.js';
import { RegulatoryPersistenceModule } from './regulatory-persistence.module.js';
import { RegulatoryVersionsService } from './regulatory-versions.service.js';
import { RegulatoryController } from './regulatory.controller.js';

/** Platform-admin management of the global regulatory configuration. */
@Module({
  imports: [
    PlatformAuthCoreModule,
    PlatformAuditModule,
    RegulatoryPersistenceModule,
    RegulatoryCoreModule,
    VehicleClassesModule,
  ],
  controllers: [RegulatoryController],
  providers: [RegulatoryCatalogService, RegulatoryVersionsService],
})
export class RegulatoryModule {}
