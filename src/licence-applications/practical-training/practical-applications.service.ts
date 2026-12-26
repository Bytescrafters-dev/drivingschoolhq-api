import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../common/clock/clock.js';
import { AppError } from '../../common/errors/app-error.js';
import type { RequestMeta } from '../../common/http/request-meta.js';
import { businessToday } from '../../common/time/calendar-date.js';
import { TransactionManager } from '../../prisma/transaction-manager.js';
import { TenantAuditAction } from '../../tenant/audit/common/tenant-audit-action.js';
import type { AuthenticatedTenantUser } from '../../tenant/auth/interfaces/authenticated-tenant-user.js';
import type { WorkingBranch } from '../../tenant/branches/interfaces/working-branch.js';
import { ApplicationAccess } from '../applications/application-access.service.js';
import {
  LICENCE_APPLICATION_REPOSITORY,
  type LicenceApplicationRepository,
  OPEN_STATUSES,
} from '../applications/interfaces/licence-application.repository.js';
import {
  isOverdue,
  type TrainingSessionStatus,
} from '../training-schedule/domain/training-period.js';
import {
  TRAINING_SCHEDULE_REPOSITORY,
  type TrainingScheduleRepository,
} from '../training-schedule/interfaces/training-schedule.repository.js';
import type {
  PracticalProgress,
  TrainingMetrics,
} from './domain/practical-progress.js';
import { requiredText } from './domain/practical-errors.js';
import {
  type FollowUpClass,
  type HistoryEntry,
  PRACTICAL_TRAINING_REPOSITORY,
  type PracticalTrainingRepository,
  type ReopeningRow,
} from './interfaces/practical-training.repository.js';
import {
  classNotFound,
  PracticalBookingsService,
} from './practical-bookings.service.js';
import {
  type PracticalClassState,
  PracticalProgressService,
  type PracticalState,
  trains,
} from './practical-progress.service.js';
import {
  type DrivingReadiness,
  PracticalReadinessService,
} from './practical-readiness.service.js';
import {
  PracticalSessionsService,
  type SessionItem,
} from './practical-sessions.service.js';

/** Rows returned per queue (its count is always the full number). */
const FOLLOW_UP_LIMIT = 200;

export interface PracticalOverview {
  state: PracticalState;
  classes: {
    state: PracticalClassState;
    vehicleClass: { code: string; name: string };
    /** Training readiness today; null when withdrawn or closed. */
    readiness: DrivingReadiness | null;
    reopenings: ReopeningRow[];
  }[];
  /** Finished turns and their time over every class and cycle. */
  totals: { drivingTurns: number; drivingSeconds: number };
  applicationOpen: boolean;
}

export interface FollowUpItem extends FollowUpClass {
  metrics: TrainingMetrics;
}

/** The first rows of a queue, with how many there are in all. */
export interface FollowUpQueue {
  items: FollowUpItem[];
  total: number;
}

export interface PracticalFollowUps {
  furtherTraining: FollowUpQueue;
  needsRescheduling: FollowUpQueue;
  pendingFeedback: FollowUpQueue;
  /** Planned sessions whose time passed, and running ones past their end. */
  overdueSessions: SessionItem[];
  /** Upcoming sessions nobody can book yet (or any more). */
  unreadySessions: SessionItem[];
  now: Date;
}

/**
 * Practical training seen from the licence application: progress of each
 * requested class, history, reopening, the branch's follow-ups, and what
 * happens to bookings when a class or the whole case changes.
 */
@Injectable()
export class PracticalApplicationsService {
  constructor(
    @Inject(PRACTICAL_TRAINING_REPOSITORY)
    private readonly practical: PracticalTrainingRepository,
    @Inject(TRAINING_SCHEDULE_REPOSITORY)
    private readonly schedule: TrainingScheduleRepository,
    @Inject(LICENCE_APPLICATION_REPOSITORY)
    private readonly applications: LicenceApplicationRepository,
    private readonly access: ApplicationAccess,
    private readonly bookings: PracticalBookingsService,
    private readonly progress: PracticalProgressService,
    private readonly readiness: PracticalReadinessService,
    private readonly sessions: PracticalSessionsService,
    private readonly tx: TransactionManager,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async overview(
    actor: AuthenticatedTenantUser,
    applicationId: string,
  ): Promise<PracticalOverview> {
    const application = await this.access.readable(actor, applicationId);
    const applicationOpen = OPEN_STATUSES.includes(application.status);
    const state = await this.progress.state(actor.tenantId, applicationId);
    const reopenings = await this.practical.reopenings(
      actor.tenantId,
      state.classes.map((c) => c.class.id),
    );
    const today = businessToday(this.clock.now());
    const classes: PracticalOverview['classes'] = [];
    for (const c of state.classes) {
      const requested = application.vehicleClasses.find(
        (v) => v.vehicleClass.id === c.class.vehicleClassId,
      )!;
      classes.push({
        state: c,
        vehicleClass: requested.vehicleClass,
        readiness:
          applicationOpen && c.class.status === 'ACTIVE'
            ? await this.readiness.evaluate(
                {
                  id: application.id,
                  tenantId: actor.tenantId,
                  status: application.status,
                  applicationTypeVersionId: application.version.id,
                  dmtApplicationDate: application.dmtApplicationDate,
                },
                c.class.id,
                today,
                null,
              )
            : null,
        reopenings: reopenings.filter(
          (r) => r.applicationVehicleClassId === c.class.id,
        ),
      });
    }
    return {
      state,
      classes,
      totals: {
        drivingTurns: sum(state, (m) => m.drivingTurns),
        drivingSeconds: sum(state, (m) => m.drivingSeconds),
      },
      applicationOpen,
    };
  }

  /** Every booking of the application (or one class), newest first. */
  async history(
    actor: AuthenticatedTenantUser,
    applicationId: string,
    applicationVehicleClassId: string | null,
    page: { page: number; pageSize: number },
  ): Promise<{ items: HistoryEntry[]; total: number }> {
    await this.access.readable(actor, applicationId);
    if (applicationVehicleClassId) {
      const classes = await this.applications.listVehicleClasses(
        actor.tenantId,
        applicationId,
      );
      if (!classes.some((c) => c.id === applicationVehicleClassId)) {
        throw classNotFound();
      }
    }
    return this.practical.history(
      actor.tenantId,
      applicationId,
      applicationVehicleClassId,
      page,
    );
  }

  /**
   * Starts another training cycle for a class that was marked sufficient
   * (e.g. after a failed practical test). Other classes and all history
   * stay; bookings not attended yet move to the new cycle.
   */
  async reopen(
    actor: AuthenticatedTenantUser,
    applicationId: string,
    applicationVehicleClassId: string,
    reason: string,
    meta: RequestMeta,
  ): Promise<void> {
    const text = requiredText(reason);
    await this.tx.run(async () => {
      await this.schedule.lock(actor.tenantId);
      const application = await this.access.lockWritable(actor, applicationId);
      if (!OPEN_STATUSES.includes(application.status)) {
        throw new AppError(
          'CONFLICT',
          'APPLICATION_NOT_OPEN',
          'Closed applications cannot change their training',
          { status: application.status },
        );
      }
      const state = (
        await this.progress.state(actor.tenantId, applicationId)
      ).classes.find((c) => c.class.id === applicationVehicleClassId);
      if (!state) throw classNotFound();
      if (
        state.class.status !== 'ACTIVE' ||
        !trains(state.applicability) ||
        !state.progress.completion
      ) {
        throw new AppError(
          'CONFLICT',
          'PRACTICAL_TRAINING_NOT_COMPLETED',
          'Only a class marked sufficient can be reopened',
        );
      }
      await this.newCycle(actor, application, state, text, meta);
      await this.progress.sync(actor.tenantId, applicationId);
    });
  }

  /** The branch's follow-up queues (derived; no task table). */
  async followUps(
    actor: AuthenticatedTenantUser,
    branch: WorkingBranch,
  ): Promise<PracticalFollowUps> {
    const now = this.clock.now();
    const candidates = await this.practical.followUpClasses(
      actor.tenantId,
      branch.id,
    );
    const progress = await this.progress.progressOf(
      actor.tenantId,
      candidates.map((c) => c.applicationVehicleClassId),
    );
    const items = candidates.map((c) => {
      const p = progress.get(c.applicationVehicleClassId)!;
      return { p, item: { ...c, metrics: p.current } };
    });
    const queue = (wanted: (p: PracticalProgress) => boolean) => {
      const matching = items.filter(({ p }) => wanted(p));
      return {
        items: matching.slice(0, FOLLOW_UP_LIMIT).map(({ item }) => item),
        total: matching.length,
      };
    };
    const { items: live } = await this.practical.listSessions(
      actor.tenantId,
      { branchIds: [branch.id], statuses: ['SCHEDULED', 'IN_PROGRESS'] },
      null,
    );
    const sessions = await this.sessions.withState(actor.tenantId, live);
    const isLate = (s: {
      status: TrainingSessionStatus;
      scheduledEndAt: Date;
    }) =>
      isOverdue(s, now) ||
      (s.status === 'IN_PROGRESS' && s.scheduledEndAt <= now);
    return {
      furtherTraining: queue((p) => p.needsFurtherTraining),
      needsRescheduling: queue((p) => p.needsRescheduling),
      pendingFeedback: queue((p) => p.current.pendingFeedback > 0),
      overdueSessions: sessions.filter(({ session }) => isLate(session)),
      unreadySessions: sessions.filter(
        ({ session, resourceBlocker }) =>
          session.status === 'SCHEDULED' &&
          !isLate(session) &&
          (!session.vehicleId ||
            session.assignment?.status !== 'ACCEPTED' ||
            resourceBlocker !== null),
      ),
      now,
    };
  }

  // -- hooks (caller's transaction, application locked) ---------------------

  /** The application closes: nobody driving, outstanding bookings end. */
  async onApplicationClosing(
    actor: AuthenticatedTenantUser,
    application: { id: string; branchId: string },
    reason: string,
    meta: RequestMeta,
  ): Promise<void> {
    const classes = await this.applications.listVehicleClasses(
      actor.tenantId,
      application.id,
    );
    await this.bookings.cancelOutstandingFor(
      actor,
      application,
      classes.map((c) => c.id),
      reason,
      meta,
    );
  }

  /** Classes withdrawn: the same, for those classes only. */
  async onClassesWithdrawn(
    actor: AuthenticatedTenantUser,
    application: { id: string; branchId: string },
    applicationVehicleClassIds: string[],
    meta: RequestMeta,
  ): Promise<void> {
    if (applicationVehicleClassIds.length === 0) return;
    await this.bookings.cancelOutstandingFor(
      actor,
      application,
      applicationVehicleClassIds,
      'The class was withdrawn from the application',
      meta,
    );
  }

  /**
   * Classes passed their official practical test: their upcoming bookings end
   * (sessions already started or past are left for attendance and feedback).
   */
  async onClassesCompleted(
    actor: AuthenticatedTenantUser,
    application: { id: string; branchId: string },
    applicationVehicleClassIds: string[],
    meta: RequestMeta,
  ): Promise<void> {
    if (applicationVehicleClassIds.length === 0) return;
    await this.bookings.cancelOutstandingFor(
      actor,
      application,
      applicationVehicleClassIds,
      'The class passed its practical test',
      meta,
      { upcomingOnly: true },
    );
  }

  /**
   * After classes changed: a class added back starts a new cycle when it
   * was trained before (an earlier result never counts for it), and every
   * class's progress is brought up to date.
   */
  async onClassesChanged(
    actor: AuthenticatedTenantUser,
    application: { id: string; branchId: string },
    reactivatedClassIds: string[],
    meta: RequestMeta,
  ): Promise<void> {
    if (reactivatedClassIds.length > 0) {
      const { classes } = await this.progress.state(
        actor.tenantId,
        application.id,
      );
      for (const state of classes) {
        if (
          reactivatedClassIds.includes(state.class.id) &&
          state.progress.lifetime.bookings > 0
        ) {
          await this.newCycle(
            actor,
            application,
            state,
            'The class was added back to the application',
            meta,
          );
        }
      }
    }
    await this.progress.sync(actor.tenantId, application.id);
  }

  private async newCycle(
    actor: AuthenticatedTenantUser,
    application: { id: string; branchId: string },
    state: PracticalClassState,
    reason: string,
    meta: RequestMeta,
  ): Promise<void> {
    const cycle = state.progress.currentCycle + 1;
    await this.practical.createReopening({
      tenantId: actor.tenantId,
      applicationId: application.id,
      applicationVehicleClassId: state.class.id,
      cycle,
      reason,
      actorTenantUserId: actor.id,
    });
    const carriedBookings = await this.practical.moveOutstandingToCycle(
      actor.tenantId,
      state.class.id,
      cycle,
    );
    await this.access.record(
      actor,
      application.branchId,
      application.id,
      meta,
      {
        action: TenantAuditAction.PRACTICAL_CLASS_REOPENED,
        metadata: {
          applicationVehicleClassId: state.class.id,
          cycle,
          reason,
          carriedBookings,
        },
      },
    );
  }
}

function sum(
  state: PracticalState,
  of: (metrics: TrainingMetrics) => number,
): number {
  return state.classes.reduce((n, c) => n + of(c.progress.lifetime), 0);
}
