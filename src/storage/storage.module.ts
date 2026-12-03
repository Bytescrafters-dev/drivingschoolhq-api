import { Module } from '@nestjs/common';
import { TenantAuthCoreModule } from '../tenant/auth/tenant-auth-core.module.js';
import { PrismaStoredFileRepository } from './infra/prisma-stored-file.repository.js';
import { S3ObjectStorage } from './infra/s3-object-storage.js';
import { OBJECT_STORAGE } from './interfaces/object-storage.js';
import { STORED_FILE_REPOSITORY } from './interfaces/stored-file.repository.js';
import { StorageCleanupJob } from './storage-cleanup.job.js';
import { StorageController } from './storage.controller.js';
import { StorageService } from './storage.service.js';

/** Private tenant file storage (S3) shared by the modules that own files. */
@Module({
  imports: [TenantAuthCoreModule],
  controllers: [StorageController],
  providers: [
    StorageService,
    StorageCleanupJob,
    { provide: OBJECT_STORAGE, useClass: S3ObjectStorage },
    { provide: STORED_FILE_REPOSITORY, useClass: PrismaStoredFileRepository },
  ],
  exports: [StorageService],
})
export class StorageModule {}
