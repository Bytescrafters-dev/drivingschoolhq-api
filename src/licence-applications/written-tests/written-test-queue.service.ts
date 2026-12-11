import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../common/clock/clock.js';
import { businessToday } from '../../common/time/calendar-date.js';
import type { AuthenticatedTenantUser } from '../../tenant/auth/interfaces/authenticated-tenant-user.js';
import type { WorkingBranch } from '../../tenant/branches/interfaces/working-branch.js';
import type { TheoryProgress } from '../theory-training/domain/theory-progress.js';
import { TheoryProgressService } from '../theory-training/theory-progress.service.js';
import { businessTimeNow } from './domain/attempt-rules.js';
import {
  queueOf,
  type WrittenTestProgress,
  type WrittenTestQueue,
  writtenTestProgress,
} from './domain/written-test-progress.js';
import {
  type QueueApplication,
  WRITTEN_TEST_REPOSITORY,
  type WrittenTestRepository,
} from './interfaces/written-test.repository.js';

export type QueueFilter = WrittenTestQueue | 'ALL';

export interface QueueRow {
  application: QueueApplication;
  queue: WrittenTestQueue;
  progress: WrittenTestProgress;
  theory: TheoryProgress | null;
  /** The appointment date the row is about (current, else last outcome). */
  relevantDate: Date | null;
}

export interface QueuePage {
  items: QueueRow[];
  total: number;
  counts: Record<QueueFilter, number>;
  /** More open applications than the bound: the oldest were left out. */
  truncated: boolean;
}

/** Bound on open applications classified per branch request. */
const QUEUE_LIMIT = 2000;
const QUEUES: WrittenTestQueue[] = [
  'NEEDS_CONFIRMATION',
  'PASSED',
  'AWAITING',
  'UPCOMING',
  'FOLLOW_UP',
  'NOT_SCHEDULED',
];

/**
 * The branch's Written Tests workspace (Chunk 12F): one row per open
 * application (DRAFT / ACTIVE / ON_HOLD) whose written test applies or
 * awaits confirmation, in an exclusive queue. Classified on the server from
 * batched reads, then paginated; finalized and exempt cases never appear.
 */
@Injectable()
export class WrittenTestQueueService {
  constructor(
    @Inject(WRITTEN_TEST_REPOSITORY)
    private readonly tests: WrittenTestRepository,
    private readonly theory: TheoryProgressService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async list(
    actor: AuthenticatedTenantUser,
    branch: WorkingBranch,
    query: {
      queue: QueueFilter;
      search?: string;
      from?: Date;
      to?: Date;
      page: number;
      pageSize: number;
    },
  ): Promise<QueuePage> {
    const now = this.clock.now();
    const today = businessToday(now);
    const nowTime = businessTimeNow(now);
    const applications = await this.tests.queueApplications(
      actor.tenantId,
      branch.id,
      query.search,
      QUEUE_LIMIT + 1,
    );
    const truncated = applications.length > QUEUE_LIMIT;
    if (truncated) applications.length = QUEUE_LIMIT;
    const ids = applications.map((a) => a.id);
    const attempts = await this.tests.attemptsOf(actor.tenantId, ids);
    const theory = await this.theory.progressOf(actor.tenantId, ids);
    const rows: QueueRow[] = applications.map((application) => {
      const progress = writtenTestProgress(
        attempts.filter((a) => a.applicationId === application.id),
        today,
        nowTime,
      );
      const current = progress.unresolved ?? progress.lastOutcome;
      return {
        application,
        queue: queueOf(application.writtenTestApplicability, progress),
        progress,
        theory: theory.get(application.id) ?? null,
        relevantDate: current
          ? (current.actualExamDate ?? current.scheduledDate)
          : null,
      };
    });
    // A date filter keeps only rows with a relevant appointment date in range.
    const dated = rows.filter(
      (r) =>
        (!query.from && !query.to) ||
        (r.relevantDate !== null &&
          (!query.from || r.relevantDate >= query.from) &&
          (!query.to || r.relevantDate <= query.to)),
    );
    const counts = Object.fromEntries([
      ...QUEUES.map((q) => [q, dated.filter((r) => r.queue === q).length]),
      ['ALL', dated.length],
    ]) as Record<QueueFilter, number>;
    const selected = dated
      .filter((r) => query.queue === 'ALL' || r.queue === query.queue)
      .sort(
        (x, y) =>
          (x.relevantDate?.getTime() ?? Number.MAX_SAFE_INTEGER) -
            (y.relevantDate?.getTime() ?? Number.MAX_SAFE_INTEGER) ||
          x.application.applicationNumber.localeCompare(
            y.application.applicationNumber,
          ),
      );
    const start = (query.page - 1) * query.pageSize;
    return {
      items: selected.slice(start, start + query.pageSize),
      total: selected.length,
      counts,
      truncated,
    };
  }
}
