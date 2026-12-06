import { Module } from '@nestjs/common';
import { RegulatoryConfigReader } from './regulatory-config-reader.service.js';
import { RegulatoryPersistenceModule } from './regulatory-persistence.module.js';

/**
 * The published regulatory configuration, read-only, for the driving-school
 * side. Exports RegulatoryConfigReader only: the repositories (which can
 * write) stay inside the platform module.
 */
@Module({
  imports: [RegulatoryPersistenceModule],
  providers: [RegulatoryConfigReader],
  exports: [RegulatoryConfigReader],
})
export class RegulatoryCoreModule {}
