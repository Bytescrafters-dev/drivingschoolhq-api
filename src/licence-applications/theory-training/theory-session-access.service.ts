import { Inject, Injectable } from '@nestjs/common';
import { AppError } from '../../common/errors/app-error.js';
import type { RequestMeta } from '../../common/http/request-meta.js';
import { BranchStatus } from '../../generated/prisma/enums.js';
import {
  type TenantAuditAction,
  TenantAuditTarget,
} from '../../tenant/audit/common/tenant-audit-action.js';
import { TenantAuditService } from '../../tenant/audit/tenant-audit.service.js';
import type { AuthenticatedTenantUser } from '../../tenant/auth/interfaces/authenticated-tenant-user.js';
import { viewerOf } from '../../tenant/branches/branch-access.service.js';
import {
  BRANCH_REPOSITORY,
  type BranchRepository,
} from '../../tenant/branches/interfaces/branch.repository.js';
import { branchClosed } from '../applications/application-access.service.js';
import {
  TRAINING_SCHEDULE_REPOSITORY,
  type TrainingScheduleRepository,
} from '../training-schedule/interfaces/training-schedule.repository.js';
import {
  type SessionRow,
  THEORY_TRAINING_REPOSITORY,
  type TheoryTrainingRepository,
} from './interfaces/theory-training.repository.js';

/**
 * How every use case reaches a theory session by id: through the session's
 * own branch (never X-Branch-Id). Reads need access to it (closed branches
 * included); writes take the tenant's training lock and need the
 * branch ACTIVE. Inaccessible sessions are 404.
 */
@Injectable()
export class TheorySessionAccess {
  constructor(
    @Inject(THEORY_TRAINING_REPOSITORY)
    private readonly theory: TheoryTrainingRepository,
    @Inject(TRAINING_SCHEDULE_REPOSITORY)
    private readonly schedule: TrainingScheduleRepository,
    @Inject(BRANCH_REPOSITORY) private readonly branches: BranchRepository,
    private readonly audit: TenantAuditService,
  ) {}

  async readable(
    actor: AuthenticatedTenantUser,
    id: string,
  ): Promise<SessionRow> {
    const session = await this.theory.findSession(actor.tenantId, id);
    if (
      !session ||
      !(await this.branches.findAccessible(viewerOf(actor), session.branchId))
    ) {
      throw sessionNotFound();
    }
    return session;
  }

  /** Inside a transaction: takes the scheduling lock, then loads the session. */
  async lockWritable(
    actor: AuthenticatedTenantUser,
    id: string,
  ): Promise<SessionRow> {
    await this.schedule.lock(actor.tenantId);
    const session = await this.theory.findSession(actor.tenantId, id);
    if (!session) throw sessionNotFound();
    const branch = await this.branches.findAccessible(
      viewerOf(actor),
      session.branchId,
    );
    if (!branch) throw sessionNotFound();
    if (branch.status !== BranchStatus.ACTIVE) throw branchClosed();
    return session;
  }

  /** Audits a session change (same transaction as the change). */
  record(
    actor: AuthenticatedTenantUser,
    session: { id: string; branchId: string },
    meta: RequestMeta,
    entry: { action: TenantAuditAction; metadata: Record<string, unknown> },
  ): Promise<void> {
    return this.audit.record({
      tenantId: actor.tenantId,
      actorTenantUserId: actor.id,
      target: {
        type: TenantAuditTarget.THEORY_TRAINING_SESSION,
        id: session.id,
      },
      branchId: session.branchId,
      meta,
      ...entry,
    });
  }
}

export function sessionNotFound(): AppError {
  return new AppError(
    'NOT_FOUND',
    'THEORY_SESSION_NOT_FOUND',
    'Training session not found',
  );
}
