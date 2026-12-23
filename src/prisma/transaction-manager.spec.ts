import { expectAppError } from '../../test/support/fakes.js';
import { Prisma } from '../generated/prisma/client.js';
import type { PrismaService } from './prisma.service.js';
import { TransactionManager } from './transaction-manager.js';

function managerFailingWith(error: unknown): TransactionManager {
  const prisma = {
    $transaction: () => Promise.reject(error),
  } as unknown as PrismaService;
  return new TransactionManager(prisma);
}

describe('TransactionManager', () => {
  it('turns a deadlock / write conflict into a retryable CONCURRENT_UPDATE', async () => {
    const conflict = new Prisma.PrismaClientKnownRequestError(
      'Transaction failed due to a write conflict or a deadlock',
      { code: 'P2034', clientVersion: 'test' },
    );
    await expectAppError(
      managerFailingWith(conflict).run(async () => 1),
      'CONCURRENT_UPDATE',
    );
  });

  it('turns a timed-out transaction into a retryable error', async () => {
    const timeout = new Prisma.PrismaClientKnownRequestError(
      'Transaction already closed',
      { code: 'P2028', clientVersion: 'test' },
    );
    await expectAppError(
      managerFailingWith(timeout).run(async () => 1),
      'OPERATION_TIMED_OUT',
    );
  });

  it('passes other errors through unchanged', async () => {
    const other = new Error('boom');
    await expect(managerFailingWith(other).run(async () => 1)).rejects.toBe(
      other,
    );
  });
});
