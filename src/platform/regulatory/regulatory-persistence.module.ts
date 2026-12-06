import { Module } from '@nestjs/common';
import { PrismaRegulatoryCatalogRepository } from './infra/prisma-regulatory-catalog.repository.js';
import { PrismaRegulatoryVersionRepository } from './infra/prisma-regulatory-version.repository.js';
import { REGULATORY_CATALOG_REPOSITORY } from './interfaces/regulatory-catalog.repository.js';
import { REGULATORY_VERSION_REPOSITORY } from './interfaces/regulatory-version.repository.js';

/** Regulatory configuration repositories (platform side only). */
@Module({
  providers: [
    {
      provide: REGULATORY_CATALOG_REPOSITORY,
      useClass: PrismaRegulatoryCatalogRepository,
    },
    {
      provide: REGULATORY_VERSION_REPOSITORY,
      useClass: PrismaRegulatoryVersionRepository,
    },
  ],
  exports: [REGULATORY_CATALOG_REPOSITORY, REGULATORY_VERSION_REPOSITORY],
})
export class RegulatoryPersistenceModule {}
