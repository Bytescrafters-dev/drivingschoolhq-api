import { Module } from '@nestjs/common';
import { RegulatoryCoreModule } from '../platform/regulatory/regulatory-core.module.js';
import { TenantAuthCoreModule } from '../tenant/auth/tenant-auth-core.module.js';
import { BranchesCoreModule } from '../tenant/branches/branches-core.module.js';
import { BranchProfileCoreModule } from '../tenant/branches/profile/branch-profile-core.module.js';
import {
  LicenceApplicationOptionsController,
  LicenceApplicationTypesController,
} from './configuration/licence-application-options.controller.js';
import { LicenceApplicationOptionsService } from './configuration/licence-application-options.service.js';

/**
 * Licence applications (driving-school domain). Reads the global regulatory
 * configuration through RegulatoryConfigReader only.
 */
@Module({
  imports: [
    TenantAuthCoreModule,
    BranchesCoreModule,
    BranchProfileCoreModule,
    RegulatoryCoreModule,
  ],
  controllers: [
    LicenceApplicationTypesController,
    LicenceApplicationOptionsController,
  ],
  providers: [LicenceApplicationOptionsService],
})
export class LicenceApplicationsModule {}
