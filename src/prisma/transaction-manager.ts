import { AsyncLocalStorage } from 'node:async_hooks';
import { Injectable } from '@nestjs/common';
import { AppError } from '../common/errors/app-error.js';
import type { Prisma } from '../generated/prisma/client.js';
import {
  isTransactionConflict,
  isTransactionTimeout,
} from './prisma-errors.js';
import { PrismaService } from './prisma.service.js';

/** For use cases that change up to a session's whole roster. */
export const LONG_TX = { timeoutMs: 30_000 };

export type DbClient = Prisma.TransactionClient;

/**
 * Runs a use case inside one Prisma interactive transaction. Repositories read
 * `client`, which resolves to the active transaction client when called inside
 * `run()` and to the root client otherwise, so every repository call in a use
 * case participates in the same transaction without passing `tx` around.
 *
 * Do not perform network calls (email, HTTP, etc.) inside `run()`.
 *
 * A transaction Postgres aborts as a deadlock or write conflict surfaces as
 * a retryable 409 CONCURRENT_UPDATE instead of an unexplained 500; one that
 * ran out of time (rolled back) as a retryable 409 OPERATION_TIMED_OUT.
 */
@Injectable()
export class TransactionManager {
  private readonly storage = new AsyncLocalStorage<DbClient>();

  constructor(private readonly prisma: PrismaService) {}

  get client(): DbClient {
    return this.storage.getStore() ?? this.prisma;
  }

  /** `timeoutMs`: for use cases that change many rows (default 5 s). */
  run<T>(
    work: () => Promise<T>,
    options: { timeoutMs?: number } = {},
  ): Promise<T> {
    if (this.storage.getStore()) {
      return work();
    }
    return this.prisma
      .$transaction((tx) => this.storage.run(tx, work), {
        timeout: options.timeoutMs,
      })
      .catch((error: unknown) => {
        if (isTransactionConflict(error)) {
          throw new AppError(
            'CONFLICT',
            'CONCURRENT_UPDATE',
            'Another change was saved at the same time; please try again',
          );
        }
        if (isTransactionTimeout(error)) {
          throw new AppError(
            'CONFLICT',
            'OPERATION_TIMED_OUT',
            'This took too long and nothing was saved; please try again',
          );
        }
        throw error;
      });
  }
}
