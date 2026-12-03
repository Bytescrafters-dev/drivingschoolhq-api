import { Module } from '@nestjs/common';
import { PrismaTenantSequenceRepository } from './infra/prisma-tenant-sequence.repository.js';
import { TENANT_SEQUENCE_REPOSITORY } from './interfaces/tenant-sequence.repository.js';

/** Per-tenant counters for human-readable numbers (customers, …). */
@Module({
  providers: [
    {
      provide: TENANT_SEQUENCE_REPOSITORY,
      useClass: PrismaTenantSequenceRepository,
    },
  ],
  exports: [TENANT_SEQUENCE_REPOSITORY],
})
export class TenantSequencesModule {}
