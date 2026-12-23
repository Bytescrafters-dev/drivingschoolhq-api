import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../common/clock/clock.js';
import { AppError } from '../../common/errors/app-error.js';
import type { RequestMeta } from '../../common/http/request-meta.js';
import { TransactionManager } from '../../prisma/transaction-manager.js';
import { TenantAuditAction } from '../../tenant/audit/common/tenant-audit-action.js';
import type { AuthenticatedTenantUser } from '../../tenant/auth/interfaces/authenticated-tenant-user.js';
import type { WorkingBranch } from '../../tenant/branches/interfaces/working-branch.js';
import { ApplicationAccess } from '../applications/application-access.service.js';
import {
  type LockedApplication,
  OPEN_STATUSES,
} from '../applications/interfaces/licence-application.repository.js';
import { isOverdue } from './domain/session-rules.js';
import {
  type FollowUpApplication,
  type HistoryEntry,
  type PendingFeedbackEntry,
  type SessionCounts,
  type SessionView,
  THEORY_TRAINING_REPOSITORY,
  type TheoryTrainingRepository,
} from './interfaces/theory-training.repository.js';
import {
  TRAINING_SCHEDULE_REPOSITORY,
  type TrainingScheduleRepository,
} from '../training-schedule/interfaces/training-schedule.repository.js';
import { TheoryBookingsService } from './theory-bookings.service.js';
import {
  isApplicable,
  type TheoryState,
  TheoryProgressService,
} from './theory-progress.service.js';

export interface ApplicationTheoryOverview {
  state: TheoryState;
  nextSession: SessionView | null;
  history: { items: HistoryEntry[]; total: number };
  applicationOpen: boolean;
}

export type FollowUpCategory =
  | 'FURTHER_TRAINING'
  | 'NEEDS_RESCHEDULING'
  | 'PENDING_FEEDBACK'
  | 'OVERDUE_SESSIONS'
  | 'UNASSIGNED_UPCOMING';

export interface FollowUps {
  counts: Record<FollowUpCategory, number>;
  furtherTraining: FollowUpApplication[];
  needsRescheduling: FollowUpApplication[];
  pendingFeedback: PendingFeedbackEntry[];
  overdueSessions: { session: SessionView; counts: SessionCounts }[];
  unassignedUpcoming: { session: SessionView; counts: SessionCounts }[];
  now: Date;
}

const FOLLOW_UP_LIMIT = 300;

/**
 * Written test training from the application's side (Chunk 11E/F): its
 * summary and history, explicit reopening, and the branch follow-up queues.
 */
@Injectable()
export class TheoryApplicationsService {
  constructor(
    @Inject(THEORY_TRAINING_REPOSITORY)
    private readonly theory: TheoryTrainingRepository,
    @Inject(TRAINING_SCHEDULE_REPOSITORY)
    private readonly schedule: TrainingScheduleRepository,
    private readonly access: ApplicationAccess,
    private readonly progress: TheoryProgressService,
    private readonly bookings: TheoryBookingsService,
    private readonly tx: TransactionManager,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async overview(
    actor: AuthenticatedTenantUser,
    applicationId: string,
    page: { page: number; pageSize: number },
  ): Promise<ApplicationTheoryOverview> {
    const application = await this.access.readable(actor, applicationId);
    const state = await this.progress.state(actor.tenantId, applicationId);
    const next = state.progress.nextBooking;
    return {
      state,
      nextSession: next
        ? await this.theory.sessionView(actor.tenantId, next.session.id)
        : null,
      history: await this.theory.history(actor.tenantId, applicationId, page),
      applicationOpen: OPEN_STATUSES.includes(application.status),
    };
  }

  /**
   * Starts a new progression cycle after completion (reason required):
   * earlier outcomes never complete the new cycle; history is kept.
   */
  async reopen(
    actor: AuthenticatedTenantUser,
    applicationId: string,
    reason: string,
    meta: RequestMeta,
  ): Promise<void> {
    const text = reason.trim();
    if (!text) {
      throw new AppError('BAD_REQUEST', 'REASON_REQUIRED', 'Give a reason');
    }
    await this.tx.run(async () => {
      await this.schedule.lock(actor.tenantId);
      const application = await this.openApplication(actor, applicationId);
      const outcome = await this.reopenLocked(actor, application, text, meta);
      if (outcome === 'NOT_COMPLETED') {
        throw new AppError(
          'CONFLICT',
          'THEORY_TRAINING_NOT_COMPLETED',
          'Only completed theory training can be reopened',
        );
      }
    });
  }

  /** Whether theory training was reopened at or after the given time. */
  async reopenedSince(
    tenantId: string,
    applicationId: string,
    since: Date,
  ): Promise<boolean> {
    const at = await this.theory.latestReopeningAt(tenantId, applicationId);
    return at !== null && at >= since;
  }

  /** The tenant's training lock: take it before any application lock. */
  lockScheduling(tenantId: string): Promise<void> {
    return this.schedule.lock(tenantId);
  }

  /**
   * Reopens a completed cycle (caller holds the theory lock, then the open
   * application's lock). Incomplete training stays as it is
   * ('NOT_COMPLETED'); not applicable → THEORY_TRAINING_NOT_APPLICABLE.
   */
  async reopenLocked(
    actor: AuthenticatedTenantUser,
    application: { id: string; branchId: string },
    reason: string,
    meta: RequestMeta,
  ): Promise<'REOPENED' | 'NOT_COMPLETED'> {
    const state = await this.progress.state(actor.tenantId, application.id);
    if (!state.stage || !isApplicable(state.applicability)) {
      throw new AppError(
        'CONFLICT',
        'THEORY_TRAINING_NOT_APPLICABLE',
        'Written test training is not needed for this application',
      );
    }
    if (!state.progress.completion) return 'NOT_COMPLETED';
    const cycle = state.progress.currentCycle + 1;
    await this.theory.createReopening({
      tenantId: actor.tenantId,
      applicationId: application.id,
      applicationStageId: state.stage.id,
      cycle,
      reason,
      actorTenantUserId: actor.id,
    });
    // Bookings not yet attended carry over into the new cycle.
    const carried = await this.theory.moveOutstandingToCycle(
      actor.tenantId,
      application.id,
      cycle,
    );
    await this.access.record(
      actor,
      application.branchId,
      application.id,
      meta,
      {
        action: TenantAuditAction.THEORY_TRAINING_REOPENED,
        metadata: { cycle, carriedBookings: carried },
      },
    );
    await this.progress.sync(actor.tenantId, application.id);
    return 'REOPENED';
  }

  /**
   * Called when a stage determination changes the theory applicability:
   * EXEMPT cancels the outstanding bookings (history kept); an unresolved
   * conditional only blocks new bookings.
   */
  async onApplicabilityChanged(
    actor: AuthenticatedTenantUser,
    application: { id: string; branchId: string },
    meta: RequestMeta,
  ): Promise<void> {
    const state = await this.progress.state(actor.tenantId, application.id);
    if (state.applicability === 'EXEMPT') {
      await this.bookings.cancelOutstandingFor(
        actor,
        application,
        'Written test training is no longer needed for this application',
        meta,
      );
    }
  }

  /** The branch's follow-up queues (derived; no task table). */
  async followUps(
    actor: AuthenticatedTenantUser,
    branch: WorkingBranch,
  ): Promise<FollowUps> {
    const now = this.clock.now();
    const candidates = await this.theory.followUpApplications(
      actor.tenantId,
      branch.id,
      FOLLOW_UP_LIMIT,
    );
    // One batched progress computation for every candidate (no N+1).
    const applicable = candidates.filter((c) => isApplicable(c.applicability));
    const progress = await this.progress.progressOf(
      actor.tenantId,
      applicable.map((c) => c.id),
    );
    const furtherTraining: FollowUpApplication[] = [];
    const needsRescheduling: FollowUpApplication[] = [];
    for (const {
      applicability: _applicability,
      ...application
    } of applicable) {
      const p = progress.get(application.id)!;
      if (p.needsFurtherTraining) furtherTraining.push(application);
      if (p.needsRescheduling) needsRescheduling.push(application);
    }
    const pendingFeedback = await this.theory.pendingFeedback(
      actor.tenantId,
      branch.id,
      FOLLOW_UP_LIMIT,
    );
    const live = await this.theory.listSessions(
      actor.tenantId,
      { branchIds: [branch.id], statuses: ['SCHEDULED', 'IN_PROGRESS'] },
      null,
    );
    const counts = await this.theory.sessionCounts(
      actor.tenantId,
      live.items.map((s) => s.id),
    );
    const withCounts = live.items.map((session) => ({
      session,
      counts: counts.get(session.id)!,
    }));
    const overdueSessions = withCounts.filter(
      ({ session }) =>
        isOverdue(session, now) ||
        (session.status === 'IN_PROGRESS' && session.scheduledEndAt <= now),
    );
    const unassignedUpcoming = withCounts.filter(
      ({ session }) =>
        session.status === 'SCHEDULED' &&
        session.trainerTenantUserId === null &&
        !isOverdue(session, now),
    );
    return {
      counts: {
        FURTHER_TRAINING: furtherTraining.length,
        NEEDS_RESCHEDULING: needsRescheduling.length,
        PENDING_FEEDBACK: pendingFeedback.length,
        OVERDUE_SESSIONS: overdueSessions.length,
        UNASSIGNED_UPCOMING: unassignedUpcoming.length,
      },
      furtherTraining,
      needsRescheduling,
      pendingFeedback,
      overdueSessions,
      unassignedUpcoming,
      now,
    };
  }

  private async openApplication(
    actor: AuthenticatedTenantUser,
    applicationId: string,
  ): Promise<LockedApplication> {
    const application = await this.access.lockWritable(actor, applicationId);
    if (!OPEN_STATUSES.includes(application.status)) {
      throw new AppError(
        'CONFLICT',
        'APPLICATION_NOT_OPEN',
        'Closed applications cannot change their training',
        { status: application.status },
      );
    }
    return application;
  }
}
