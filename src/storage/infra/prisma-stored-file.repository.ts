import { Injectable } from '@nestjs/common';
import { StoredFileStatus } from '../../generated/prisma/enums.js';
import { TransactionManager } from '../../prisma/transaction-manager.js';
import type {
  NewStoredFile,
  StoredFile,
  StoredFileRepository,
} from '../interfaces/stored-file.repository.js';

@Injectable()
export class PrismaStoredFileRepository implements StoredFileRepository {
  constructor(private readonly tx: TransactionManager) {}

  create(file: NewStoredFile): Promise<StoredFile> {
    return this.tx.client.storedFile.create({ data: file });
  }

  findById(tenantId: string, id: string): Promise<StoredFile | null> {
    return this.tx.client.storedFile.findFirst({ where: { tenantId, id } });
  }

  async lockById(tenantId: string, id: string): Promise<StoredFile | null> {
    await this.tx.client.$queryRaw`
      SELECT id FROM stored_files
      WHERE id = ${id}::uuid AND "tenantId" = ${tenantId}::uuid
      FOR UPDATE`;
    return this.findById(tenantId, id);
  }

  async markAvailable(
    tenantId: string,
    id: string,
    storageKey: string,
    at: Date,
  ): Promise<void> {
    await this.tx.client.storedFile.update({
      where: { tenantId_id: { tenantId, id } },
      data: { status: StoredFileStatus.AVAILABLE, storageKey, availableAt: at },
      select: { id: true },
    });
  }

  countPendingByUploader(tenantId: string, tenantUserId: string, since: Date) {
    return this.tx.client.storedFile.count({
      where: {
        tenantId,
        uploadedByTenantUserId: tenantUserId,
        status: StoredFileStatus.PENDING,
        createdAt: { gte: since },
      },
    });
  }

  listStalePending(before: Date, limit: number) {
    return this.tx.client.storedFile.findMany({
      where: { status: StoredFileStatus.PENDING, createdAt: { lt: before } },
      select: { id: true, tenantId: true },
      orderBy: { createdAt: 'asc' },
      take: limit,
    });
  }

  async deleteIfPending(tenantId: string, id: string): Promise<boolean> {
    const { count } = await this.tx.client.storedFile.deleteMany({
      where: { tenantId, id, status: StoredFileStatus.PENDING },
    });
    return count === 1;
  }
}
