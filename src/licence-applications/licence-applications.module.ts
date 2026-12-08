import { Module } from '@nestjs/common';
import { CustomersModule } from '../customers/customers.module.js';
import { RegulatoryCoreModule } from '../platform/regulatory/regulatory-core.module.js';
import { StorageModule } from '../storage/storage.module.js';
import { TenantAuditModule } from '../tenant/audit/tenant-audit.module.js';
import { TenantAuthCoreModule } from '../tenant/auth/tenant-auth-core.module.js';
import { BranchesCoreModule } from '../tenant/branches/branches-core.module.js';
import { BranchProfileCoreModule } from '../tenant/branches/profile/branch-profile-core.module.js';
import { TenantSequencesModule } from '../tenant/sequences/tenant-sequences.module.js';
import { ApplicationClassAmendmentsController } from './amendments/application-class-amendments.controller.js';
import { ApplicationClassAmendmentsService } from './amendments/application-class-amendments.service.js';
import { ApplicationAccess } from './applications/application-access.service.js';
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
import { ApplicationFinancesController } from './finances/application-finances.controller.js';
import { ApplicationFinancesService } from './finances/application-finances.service.js';
import { PrismaApplicationFinanceRepository } from './finances/infra/prisma-application-finance.repository.js';
import { APPLICATION_FINANCE_REPOSITORY } from './finances/interfaces/application-finance.repository.js';

/**
 * Licence applications (driving-school domain): the core case, its finances
 * (package price, payments, closure) and class amendments. Depends on
 * customers (never the reverse) and reads the global regulatory
 * configuration through RegulatoryConfigReader only. Customer finances here
 * are unrelated to platform billing (TenantInvoice/TenantPayment).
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
    ApplicationFinancesController,
    ApplicationClassAmendmentsController,
  ],
  providers: [
    LicenceApplicationOptionsService,
    ApplicationAccess,
    LicenceApplicationsService,
    ApplicationFinancesService,
    ApplicationClassAmendmentsService,
    {
      provide: LICENCE_APPLICATION_REPOSITORY,
      useClass: PrismaLicenceApplicationRepository,
    },
    {
      provide: APPLICATION_FINANCE_REPOSITORY,
      useClass: PrismaApplicationFinanceRepository,
    },
  ],
})
export class LicenceApplicationsModule {}
