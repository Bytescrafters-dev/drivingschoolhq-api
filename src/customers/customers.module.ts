import { Module } from '@nestjs/common';
import { TenantAuditModule } from '../tenant/audit/tenant-audit.module.js';
import { TenantAuthCoreModule } from '../tenant/auth/tenant-auth-core.module.js';
import { BranchesCoreModule } from '../tenant/branches/branches-core.module.js';
import { StorageModule } from '../storage/storage.module.js';
import { TenantSequencesModule } from '../tenant/sequences/tenant-sequences.module.js';
import { CustomersController } from './customers.controller.js';
import { CustomersService } from './customers.service.js';
import { PrismaCustomerRepository } from './infra/prisma-customer.repository.js';
import { CUSTOMER_REPOSITORY } from './interfaces/customer.repository.js';

/** Customer core (driving-school domain): school-wide customer records. */
@Module({
  imports: [
    TenantAuthCoreModule,
    BranchesCoreModule,
    TenantAuditModule,
    TenantSequencesModule,
    StorageModule,
  ],
  controllers: [CustomersController],
  providers: [
    CustomersService,
    { provide: CUSTOMER_REPOSITORY, useClass: PrismaCustomerRepository },
  ],
  exports: [CustomersService],
})
export class CustomersModule {}
