import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../common/clock/clock.js';
import { AppError } from '../../common/errors/app-error.js';
import type { RequestMeta } from '../../common/http/request-meta.js';
import {
  type PreferredLanguage,
  TenantRole,
  TenantUserStatus,
  type TheorySessionStatus,
} from '../../generated/prisma/enums.js';
import { TransactionManager } from '../../prisma/transaction-manager.js';
import { TenantAuditAction } from '../../tenant/audit/common/tenant-audit-action.js';
import type { AuthenticatedTenantUser } from '../../tenant/auth/interfaces/authenticated-tenant-user.js';
import { viewerOf } from '../../tenant/branches/branch-access.service.js';
import {
  BRANCH_REPOSITORY,
  type BranchRepository,
} from '../../tenant/branches/interfaces/branch.repository.js';
import type { WorkingBranch } from '../../tenant/branches/interfaces/working-branch.js';
import { TenantPermission } from '../../tenant/permissions/tenant-permission.js';
import { tenantRoleHasPermissions } from '../../tenant/permissions/tenant-role-permissions.js';
import type { PersonRef } from '../applications/interfaces/licence-application.repository.js';
import {
  acknowledgedEntry,
  assertAcknowledged,
  type WarningAcknowledgement,
} from '../training-schedule/domain/training-warnings.js';
import {
  TRAINING_SCHEDULE_REPOSITORY,
  type TrainingScheduleRepository,
} from '../training-schedule/interfaces/training-schedule.repository.js';
import { TrainingOverlapsService } from '../training-schedule/training-overlaps.service.js';
import {
  assertSessionStatus,
  type Period,
  validateSchedule,
} from './domain/session-rules.js';
import {
  type SessionChange,
  type SessionCounts,
  type SessionDetails,
  type SessionFilter,
  type RosterEntry,
  type SessionRow,
  type SessionView,
  THEORY_TRAINING_REPOSITORY,
  type TheoryTrainingRepository,
  type TrainerRow,
} from './interfaces/theory-training.repository.js';
import { TheoryBookingsService } from './theory-bookings.service.js';
import {
  sessionNotFound,
  TheorySessionAccess,
} from './theory-session-access.service.js';

export interface SessionInput {
  title?: string | null;
  scheduledStartAt: Date;
  scheduledEndAt: Date;
  trainerTenantUserId?: string | null;
  capacity?: number | null;
  language?: PreferredLanguage | null;
  location?: string | null;
  notes?: string | null;
  acknowledgement?: WarningAcknowledgement | null;
}

export type SessionPatch = Partial<
  Omit<SessionInput, 'trainerTenantUserId'>
> & {
  acknowledgeCapacityBelowEnrolment?: boolean;
};

export interface SessionListing {
  items: { session: SessionView; counts: SessionCounts }[];
  total: number;
  now: Date;
}

/** Roles that can be assigned as theory trainers. */
export const TRAINER_ROLES: TenantRole[] = Object.values(TenantRole).filter(
  (role) =>
    tenantRoleHasPermissions(role, [TenantPermission.THEORY_TRAINING_TRAIN]),
);

/**
 * Written-test training sessions of a branch (Chunk 11A/B): scheduling,
 * trainer assignment while SCHEDULED, cancellation, lists. Every write takes
 * the tenant's training lock first, so trainer and participant
 * overlap checks can't race.
 */
@Injectable()
export class TheorySessionsService {
  constructor(
    @Inject(THEORY_TRAINING_REPOSITORY)
    private readonly theory: TheoryTrainingRepository,
    @Inject(TRAINING_SCHEDULE_REPOSITORY)
    private readonly schedule: TrainingScheduleRepository,
    @Inject(BRANCH_REPOSITORY) private readonly branches: BranchRepository,
    private readonly access: TheorySessionAccess,
    private readonly overlaps: TrainingOverlapsService,
    private readonly bookings: TheoryBookingsService,
    private readonly tx: TransactionManager,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async create(
    actor: AuthenticatedTenantUser,
    branch: WorkingBranch,
    input: SessionInput,
    meta: RequestMeta,
  ): Promise<string> {
    const details = sessionDetails(input);
    const period = periodOf(details);
    validateSchedule(period, this.clock.now());
    const trainerId = input.trainerTenantUserId ?? null;
    return this.tx.run(async () => {
      await this.schedule.lock(actor.tenantId);
      if (trainerId) {
        await this.assertTrainerAvailable(
          actor.tenantId,
          branch.id,
          trainerId,
          period,
          null,
        );
      }
      const warnings = trainerId
        ? await this.overlaps.instructorWarnings(actor, trainerId, period, {
            type: 'PRACTICAL',
          })
        : [];
      assertAcknowledged(
        'THEORY_SESSION_CREATE',
        [branch.id],
        warnings,
        input.acknowledgement,
      );
      const id = await this.theory.createSession({
        ...details,
        tenantId: actor.tenantId,
        branchId: branch.id,
        trainerTenantUserId: trainerId,
        createdByTenantUserId: actor.id,
      });
      await this.access.record(actor, { id, branchId: branch.id }, meta, {
        action: TenantAuditAction.THEORY_SESSION_CREATED,
        metadata: {
          scheduledStartAt: details.scheduledStartAt,
          scheduledEndAt: details.scheduledEndAt,
          trainerTenantUserId: trainerId,
          capacity: details.capacity,
        },
      });
      if (warnings.length > 0) {
        await this.access.record(
          actor,
          { id, branchId: branch.id },
          meta,
          acknowledgedEntry('THEORY_SESSION_CREATE', warnings),
        );
      }
      return id;
    });
  }

  /** Details and schedule (SCHEDULED only; the trainer via assignTrainer). */
  async update(
    actor: AuthenticatedTenantUser,
    id: string,
    input: SessionPatch,
    meta: RequestMeta,
  ): Promise<void> {
    await this.tx.run(async () => {
      const session = await this.access.lockWritable(actor, id);
      assertSessionStatus(session, 'SCHEDULED');
      const change = changedDetails(session, input);
      if (Object.keys(change).length === 0) return;
      const period: Period = {
        startsAt: change.scheduledStartAt ?? session.scheduledStartAt,
        endsAt: change.scheduledEndAt ?? session.scheduledEndAt,
      };
      const moved =
        change.scheduledStartAt !== undefined ||
        change.scheduledEndAt !== undefined;
      if (moved) {
        validateSchedule(period, this.clock.now());
        if (session.trainerTenantUserId) {
          await this.assertTrainerFree(
            actor.tenantId,
            session.trainerTenantUserId,
            period,
            session.id,
          );
        }
        await this.bookings.assertParticipantsFree(actor, session, period);
        const warnings = [
          ...(session.trainerTenantUserId
            ? await this.overlaps.instructorWarnings(
                actor,
                session.trainerTenantUserId,
                period,
                { type: 'PRACTICAL' },
              )
            : []),
          ...(await this.bookings.practicalOverlaps(actor, session, period)),
        ];
        assertAcknowledged(
          'THEORY_SESSION_UPDATE',
          [session.id],
          warnings,
          input.acknowledgement,
        );
        if (warnings.length > 0) {
          await this.access.record(
            actor,
            session,
            meta,
            acknowledgedEntry('THEORY_SESSION_UPDATE', warnings),
          );
        }
      }
      let enrolledNow: number | null = null;
      if (change.capacity !== undefined && change.capacity !== null) {
        const enrolled =
          (await this.theory.sessionCounts(actor.tenantId, [session.id])).get(
            session.id,
          )?.enrolled ?? 0;
        enrolledNow = enrolled;
        if (
          enrolled > change.capacity &&
          !input.acknowledgeCapacityBelowEnrolment
        ) {
          throw new AppError(
            'CONFLICT',
            'SESSION_CAPACITY_BELOW_ENROLMENT',
            `${enrolled} applicants are booked; confirm to set the capacity to ${change.capacity}`,
            {
              capacity: change.capacity,
              currentParticipants: enrolled,
              acknowledgementRequired: true,
            },
          );
        }
      }
      await this.theory.updateSession(actor.tenantId, session.id, change);
      await this.access.record(actor, session, meta, {
        action: moved
          ? TenantAuditAction.THEORY_SESSION_RESCHEDULED
          : TenantAuditAction.THEORY_SESSION_UPDATED,
        metadata: {
          fields: Object.keys(change),
          ...(moved
            ? {
                from: {
                  start: session.scheduledStartAt,
                  end: session.scheduledEndAt,
                },
                to: { start: period.startsAt, end: period.endsAt },
              }
            : {}),
          ...(change.capacity !== undefined
            ? {
                capacity: {
                  from: session.capacity,
                  to: change.capacity,
                  enrolled: enrolledNow,
                  belowEnrolmentAcknowledged:
                    input.acknowledgeCapacityBelowEnrolment === true,
                },
              }
            : {}),
        },
      });
    });
  }

  /**
   * Assigns, replaces or removes the trainer (SCHEDULED only; a reason is
   * required to replace or remove). Locked once the session starts.
   */
  async assignTrainer(
    actor: AuthenticatedTenantUser,
    id: string,
    trainerId: string | null,
    reason: string | null,
    meta: RequestMeta,
    acknowledgement?: WarningAcknowledgement | null,
  ): Promise<void> {
    await this.tx.run(async () => {
      const session = await this.access.lockWritable(actor, id);
      if (session.status !== 'SCHEDULED') {
        throw new AppError(
          'CONFLICT',
          'TRAINER_ASSIGNMENT_LOCKED',
          'The trainer can only change before the session starts',
          { status: session.status },
        );
      }
      const previous = session.trainerTenantUserId;
      if (previous === trainerId) return;
      const text = reason?.trim() || null;
      if (previous && !text) {
        throw new AppError(
          'BAD_REQUEST',
          'REASON_REQUIRED',
          'Give a reason for changing or removing the trainer',
        );
      }
      if (trainerId) {
        await this.assertTrainerAvailable(
          actor.tenantId,
          session.branchId,
          trainerId,
          periodOf(session),
          session.id,
        );
        const warnings = await this.overlaps.instructorWarnings(
          actor,
          trainerId,
          periodOf(session),
          { type: 'PRACTICAL' },
        );
        assertAcknowledged(
          'THEORY_TRAINER_ASSIGN',
          [session.id, trainerId],
          warnings,
          acknowledgement,
        );
        if (warnings.length > 0) {
          await this.access.record(
            actor,
            session,
            meta,
            acknowledgedEntry('THEORY_TRAINER_ASSIGN', warnings),
          );
        }
      }
      await this.theory.updateSession(actor.tenantId, session.id, {
        trainerTenantUserId: trainerId,
      });
      await this.access.record(actor, session, meta, {
        action: !previous
          ? TenantAuditAction.THEORY_SESSION_TRAINER_ASSIGNED
          : trainerId
            ? TenantAuditAction.THEORY_SESSION_TRAINER_REASSIGNED
            : TenantAuditAction.THEORY_SESSION_TRAINER_UNASSIGNED,
        metadata: { from: previous, to: trainerId, reason: text },
      });
    });
  }

  /** Cancels a SCHEDULED session and its outstanding bookings (history kept). */
  async cancel(
    actor: AuthenticatedTenantUser,
    id: string,
    reason: string,
    meta: RequestMeta,
  ): Promise<void> {
    const text = reason.trim();
    if (!text) {
      throw new AppError('BAD_REQUEST', 'REASON_REQUIRED', 'Give a reason');
    }
    await this.tx.run(async () => {
      const session = await this.access.lockWritable(actor, id);
      assertSessionStatus(session, 'SCHEDULED');
      const cancelledBookings = await this.bookings.cancelBookingsOf(
        actor,
        session,
        text,
        meta,
      );
      await this.theory.updateSession(actor.tenantId, session.id, {
        status: 'CANCELLED',
        cancelledAt: this.clock.now(),
        cancelledByTenantUserId: actor.id,
        cancellationReason: text,
      });
      await this.access.record(actor, session, meta, {
        action: TenantAuditAction.THEORY_SESSION_CANCELLED,
        metadata: { cancelledBookings },
      });
    });
  }

  async eligibleTrainers(
    actor: AuthenticatedTenantUser,
    branch: WorkingBranch,
  ): Promise<PersonRef[]> {
    return this.theory.eligibleTrainers(
      actor.tenantId,
      branch.id,
      TRAINER_ROLES,
    );
  }

  async list(
    actor: AuthenticatedTenantUser,
    branch: WorkingBranch,
    query: {
      from?: Date;
      to?: Date;
      statuses?: TheorySessionStatus[];
      trainer?: string | 'unassigned';
      overdue?: boolean;
      overCapacity?: boolean;
    },
    page: { page: number; pageSize: number },
  ): Promise<SessionListing> {
    const now = this.clock.now();
    const filter: SessionFilter = {
      branchIds: [branch.id],
      from: query.from,
      to: query.to,
      statuses: query.statuses,
      ...(query.trainer !== undefined
        ? {
            trainerTenantUserId:
              query.trainer === 'unassigned' ? null : query.trainer,
          }
        : {}),
      ...(query.overdue !== undefined
        ? { overdueAt: { now, overdue: query.overdue } }
        : {}),
    };
    return this.listing(actor.tenantId, filter, page, now, query.overCapacity);
  }

  /** Sessions assigned to the signed-in user (never another trainer's). */
  async mySessions(
    actor: AuthenticatedTenantUser,
    scope: 'today' | 'upcoming' | 'ongoing' | 'history' | 'all',
    page: { page: number; pageSize: number },
  ): Promise<SessionListing> {
    const now = this.clock.now();
    const branches = await this.branches.listAccessible(viewerOf(actor), {
      includeClosed: true,
    });
    const filter: SessionFilter = {
      branchIds: branches.map((b) => b.id),
      trainerTenantUserId: actor.id,
      ...scopeFilter(scope, now),
    };
    return this.listing(actor.tenantId, filter, page, now);
  }

  async detail(
    actor: AuthenticatedTenantUser,
    id: string,
  ): Promise<{
    session: SessionView;
    counts: SessionCounts;
    roster: RosterEntry[];
    now: Date;
  }> {
    const row = await this.access.readable(actor, id);
    // Trainers without the administrative view only see their own sessions.
    if (
      !tenantRoleHasPermissions(actor.role, [
        TenantPermission.THEORY_TRAINING_VIEW,
      ]) &&
      row.trainerTenantUserId !== actor.id
    ) {
      throw sessionNotFound();
    }
    const session = (await this.theory.sessionView(actor.tenantId, id))!;
    const counts = (await this.theory.sessionCounts(actor.tenantId, [id])).get(
      id,
    )!;
    const roster = await this.theory.roster(actor.tenantId, id);
    return { session, counts, roster, now: this.clock.now() };
  }

  // -- shared checks ----------------------------------------------------------

  /** An eligible trainer with no overlapping live session (lock held). */
  async assertTrainerAvailable(
    tenantId: string,
    branchId: string,
    trainerId: string,
    period: Period,
    excludeSessionId: string | null,
  ): Promise<TrainerRow> {
    const trainer = await this.eligibleTrainer(tenantId, branchId, trainerId);
    if (!trainer) {
      throw new AppError(
        'CONFLICT',
        'TRAINER_NOT_ELIGIBLE',
        'This staff member cannot train in this branch',
      );
    }
    await this.assertTrainerFree(tenantId, trainerId, period, excludeSessionId);
    return trainer;
  }

  /** The trainer if they are active, may train and may work in the branch. */
  async eligibleTrainer(
    tenantId: string,
    branchId: string,
    trainerId: string,
  ): Promise<TrainerRow | null> {
    const trainer = await this.theory.findTrainer(tenantId, trainerId);
    if (
      !trainer ||
      trainer.status !== TenantUserStatus.ACTIVE ||
      !TRAINER_ROLES.includes(trainer.role)
    ) {
      return null;
    }
    const branch = await this.branches.findAccessible(
      { tenantId, userId: trainer.id, branchAccess: trainer.branchAccess },
      branchId,
    );
    return branch ? trainer : null;
  }

  private async assertTrainerFree(
    tenantId: string,
    trainerId: string,
    period: Period,
    excludeSessionId: string | null,
  ): Promise<void> {
    const conflicts = await this.theory.liveSessionsOverlapping(
      tenantId,
      period,
      {
        trainerTenantUserId: trainerId,
        ...(excludeSessionId ? { excludeSessionId } : {}),
      },
    );
    if (conflicts.length > 0) {
      throw new AppError(
        'CONFLICT',
        'TRAINER_SCHEDULE_CONFLICT',
        'The trainer already has a training session at that time',
        {
          conflicts: conflicts.map((c) => ({
            scheduledStartAt: c.scheduledStartAt,
            scheduledEndAt: c.scheduledEndAt,
          })),
        },
      );
    }
  }

  private async listing(
    tenantId: string,
    filter: SessionFilter,
    page: { page: number; pageSize: number },
    now: Date,
    overCapacity?: boolean,
  ): Promise<SessionListing> {
    if (overCapacity === undefined) {
      const { items, total } = await this.theory.listSessions(
        tenantId,
        filter,
        page,
      );
      const counts = await this.theory.sessionCounts(
        tenantId,
        items.map((s) => s.id),
      );
      return {
        items: items.map((session) => ({
          session,
          counts: counts.get(session.id)!,
        })),
        total,
        now,
      };
    }
    // Capacity needs the counts: filter in memory (bounded per branch).
    const { items } = await this.theory.listSessions(tenantId, filter, null);
    const counts = await this.theory.sessionCounts(
      tenantId,
      items.map((s) => s.id),
    );
    const matching = items
      .map((session) => ({ session, counts: counts.get(session.id)! }))
      .filter(
        ({ session, counts: c }) =>
          (session.capacity !== null && c.enrolled > session.capacity) ===
          overCapacity,
      );
    const start = (page.page - 1) * page.pageSize;
    return {
      items: matching.slice(start, start + page.pageSize),
      total: matching.length,
      now,
    };
  }
}

function periodOf(s: { scheduledStartAt: Date; scheduledEndAt: Date }): Period {
  return { startsAt: s.scheduledStartAt, endsAt: s.scheduledEndAt };
}

function optional(value: string | null | undefined): string | null {
  return value?.trim() || null;
}

function sessionDetails(input: SessionInput): SessionDetails {
  return {
    title: optional(input.title),
    scheduledStartAt: input.scheduledStartAt,
    scheduledEndAt: input.scheduledEndAt,
    capacity: input.capacity ?? null,
    language: input.language ?? null,
    location: optional(input.location),
    notes: optional(input.notes),
  };
}

/** Only what actually changes (undefined = untouched). */
function changedDetails(
  session: SessionRow,
  input: SessionPatch,
): Partial<SessionDetails> & SessionChange {
  const change: Partial<SessionDetails> = {};
  for (const key of ['scheduledStartAt', 'scheduledEndAt'] as const) {
    const value = input[key];
    if (value !== undefined && value.getTime() !== session[key].getTime()) {
      change[key] = value;
    }
  }
  for (const key of ['title', 'location', 'notes'] as const) {
    if (input[key] === undefined) continue;
    const value = optional(input[key]);
    if (value !== session[key]) change[key] = value;
  }
  if (input.capacity !== undefined && input.capacity !== session.capacity) {
    change.capacity = input.capacity;
  }
  if (input.language !== undefined && input.language !== session.language) {
    change.language = input.language;
  }
  return change;
}

function scopeFilter(
  scope: 'today' | 'upcoming' | 'ongoing' | 'history' | 'all',
  now: Date,
): Partial<SessionFilter> {
  switch (scope) {
    case 'today': {
      // Colombo day: [00:00, 24:00) +05:30.
      const day = new Date(now.getTime() + 5.5 * 3600_000)
        .toISOString()
        .slice(0, 10);
      const from = new Date(`${day}T00:00:00+05:30`);
      return { from, to: new Date(from.getTime() + 86_400_000) };
    }
    case 'upcoming':
      return { statuses: ['SCHEDULED'], from: now };
    case 'ongoing':
      return { statuses: ['IN_PROGRESS'] };
    case 'history':
      return { statuses: ['COMPLETED', 'CANCELLED'] };
    case 'all':
      return {};
  }
}
