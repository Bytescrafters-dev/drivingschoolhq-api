import { Module } from '@nestjs/common';
import { CustomersModule } from '../customers/customers.module.js';
import { RegulatoryCoreModule } from '../platform/regulatory/regulatory-core.module.js';
import { StorageModule } from '../storage/storage.module.js';
import { TenantAuditModule } from '../tenant/audit/tenant-audit.module.js';
import { TenantAuthCoreModule } from '../tenant/auth/tenant-auth-core.module.js';
import { BranchesCoreModule } from '../tenant/branches/branches-core.module.js';
import { BranchProfileCoreModule } from '../tenant/branches/profile/branch-profile-core.module.js';
import { TenantSequencesModule } from '../tenant/sequences/tenant-sequences.module.js';
import { PrismaLicenceApplicationRepository } from './applications/infra/prisma-licence-application.repository.js';
import { LICENCE_APPLICATION_REPOSITORY } from './applications/interfaces/licence-application.repository.js';
import {
  CustomerLicenceApplicationsController,
  LicenceApplicationsController,
} from './applications/licence-applications.controller.js';
import { LicenceApplicationsService } from './applications/licence-applications.service.js';
import {
  LicenceApplicationOptionsController,
  LicenceApplicationTypesController,
} from './configuration/licence-application-options.controller.js';
import { LicenceApplicationOptionsService } from './configuration/licence-application-options.service.js';

/**
 * Licence applications (driving-school domain). Depends on customers (never
 * the reverse) and reads the global regulatory configuration through
 * RegulatoryConfigReader only.
 */
@Module({
  imports: [
    TenantAuthCoreModule,
    BranchesCoreModule,
    BranchProfileCoreModule,
    RegulatoryCoreModule,
    CustomersModule,
    TenantSequencesModule,
    TenantAuditModule,
    StorageModule,
  ],
  // The options controller first: GET …/options must not match GET …/:id.
  controllers: [
    LicenceApplicationTypesController,
    LicenceApplicationOptionsController,
    LicenceApplicationsController,
    CustomerLicenceApplicationsController,
  ],
  providers: [
    LicenceApplicationOptionsService,
    LicenceApplicationsService,
    {
      provide: LICENCE_APPLICATION_REPOSITORY,
      useClass: PrismaLicenceApplicationRepository,
    },
  ],
})
export class LicenceApplicationsModule {}
