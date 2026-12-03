import { Injectable } from '@nestjs/common';
import { TransactionManager } from '../../../prisma/transaction-manager.js';
import type {
  TenantSequenceKey,
  TenantSequenceRepository,
} from '../interfaces/tenant-sequence.repository.js';

@Injectable()
export class PrismaTenantSequenceRepository implements TenantSequenceRepository {
  constructor(private readonly tx: TransactionManager) {}

  async next(tenantId: string, key: TenantSequenceKey): Promise<number> {
    const rows = await this.tx.client.$queryRaw<{ value: number }[]>`
      INSERT INTO tenant_sequences ("tenantId", key, "nextValue")
      VALUES (${tenantId}::uuid, ${key}, 2)
      ON CONFLICT ("tenantId", key)
      DO UPDATE SET "nextValue" = tenant_sequences."nextValue" + 1
      RETURNING "nextValue" - 1 AS value`;
    return Number(rows[0]!.value);
  }
}
