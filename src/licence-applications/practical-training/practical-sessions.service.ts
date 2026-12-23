import { TenantPermission } from '../../tenant/permissions/tenant-permission.js';
import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../common/clock/clock.js';
import { AppError } from '../../common/errors/app-error.js';
import type { RequestMeta } from '../../common/http/request-meta.js';
import type {
  PracticalAssignmentStatus,
  PracticalSessionStatus,
} from '../../generated/prisma/enums.js';
import {
  LONG_TX,
  TransactionManager,
} from '../../prisma/transaction-manager.js';
import { TenantAuditAction } from '../../tenant/audit/common/tenant-audit-action.js';
import type { AuthenticatedTenantUser } from '../../tenant/auth/interfaces/authenticated-tenant-user.js';
import { viewerOf } from '../../tenant/branches/branch-access.service.js';
import {
  BRANCH_REPOSITORY,
  type BranchRepository,
} from '../../tenant/branches/interfaces/branch.repository.js';
import type { WorkingBranch } from '../../tenant/branches/interfaces/working-branch.js';
import { InstructorCapabilityService } from '../../tenant/instructors/instructor-capability.service.js';
import { VehicleCapabilityService } from '../../tenant/vehicles/vehicle-capability.service.js';
import type { PersonRef } from '../applications/interfaces/licence-application.repository.js';
import {
  assertSessionStatus,
  isOverdue,
  type Period,
  validateSchedule,
} from '../training-schedule/domain/training-period.js';
import type {
  TrainingWarning,
  WarningAcknowledgement,
} from '../training-schedule/domain/training-warnings.js';
import {
  TRAINING_SCHEDULE_REPOSITORY,
  type TrainingScheduleRepository,
} from '../training-schedule/interfaces/training-schedule.repository.js';
import { TrainingOverlapsService } from '../training-schedule/training-overlaps.service.js';
import { requiredText } from './domain/practical-errors.js';
import {
  type AssignmentRow,
  type AssignmentView,
  PRACTICAL_TRAINING_REPOSITORY,
  type PracticalTrainingRepository,
  type RosterEntry,
  type SessionChange,
  type SessionCounts,
  type SessionFilter,
  type SessionRow,
  type SessionView,
} from './interfaces/practical-training.repository.js';
import { PracticalBookingsService } from './practical-bookings.service.js';
import { PracticalResourcesService } from './practical-resources.service.js';
import {
  hasPermission,
  isAssigned,
  type LockedSession,
  PracticalSessionAccess,
} from './practical-session-access.service.js';

export interface SessionInput {
  vehicleClassCode: string;
  scheduledStartAt: Date;
  scheduledEndAt: Date;
  capacity?: number | null;
  location?: string | null;
  notes?: string | null;
  vehicleId?: string | null;
  instructorProfileId?: string | null;
  instructorNote?: string | null;
  acknowledgement?: WarningAcknowledgement | null;
}

export type SessionPatch = Partial<
  Pick<
    SessionInput,
    | 'vehicleClassCode'
    | 'scheduledStartAt'
    | 'scheduledEndAt'
    | 'capacity'
    | 'location'
    | 'notes'
  >
> & {
  /** The revision the client is looking at (refused when it moved on). */
  expectedRevision?: number;
  acknowledgement?: WarningAcknowledgement | null;
};

export interface ResourceChange {
  reason?: string | null;
  expectedRevision?: number;
  acknowledgement?: WarningAcknowledgement | null;
}

export interface SessionItem {
  session: SessionView;
  counts: SessionCounts;
  /** The vehicle or instructor can't serve it any more. */
  resourceBlocker: string | null;
}

export interface SessionListing {
  items: SessionItem[];
  total: number;
  now: Date;
}

export interface SessionDetail extends SessionItem {
  /** Staff corrected the vehicle's odometer while it was running. */
  odometerCorrected: boolean;
  roster: RosterEntry[];
  assignments: AssignmentView[];
  now: Date;
}

export type MySessionsScope =
  'today' | 'awaiting' | 'upcoming' | 'ongoing' | 'history' | 'all';

const REOFFERED = 'Session details changed';

/**
 * Practical sessions of a branch: schedule, vehicle, instructor offer and
 * answer, cancellation, lists. Every write takes the tenant's training lock
 * first, so reservations and overlap checks can't race; a vehicle is locked
 * after it.
 *
 * Changing the time, location, class, vehicle or instructor is material: it
 * raises the session's revision and offers the new details to the
 * instructor again, so an answer always belongs to exactly one version.
 * Existing bookings survive; new ones wait for the new acceptance.
 */
@Injectable()
export class PracticalSessionsService {
  constructor(
    @Inject(PRACTICAL_TRAINING_REPOSITORY)
    private readonly practical: PracticalTrainingRepository,
    @Inject(TRAINING_SCHEDULE_REPOSITORY)
    private readonly schedule: TrainingScheduleRepository,
    @Inject(BRANCH_REPOSITORY) private readonly branches: BranchRepository,
    private readonly access: PracticalSessionAccess,
    private readonly resources: PracticalResourcesService,
    private readonly bookings: PracticalBookingsService,
    private readonly overlaps: TrainingOverlapsService,
    private readonly vehicleCapability: VehicleCapabilityService,
    private readonly instructors: InstructorCapabilityService,
    private readonly tx: TransactionManager,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async create(
    actor: AuthenticatedTenantUser,
    branch: WorkingBranch,
    input: SessionInput,
    meta: RequestMeta,
  ): Promise<string> {
    const period: Period = {
      startsAt: input.scheduledStartAt,
      endsAt: input.scheduledEndAt,
    };
    validateSchedule(period, this.clock.now());
    const { tenantId } = actor;
    const vehicleClass = await this.resources.servedClass(
      tenantId,
      branch.id,
      input.vehicleClassCode,
    );
    const plan = {
      tenantId,
      branchId: branch.id,
      vehicleClassId: vehicleClass.id,
    };
    const vehicleId = input.vehicleId ?? null;
    const instructorProfileId = input.instructorProfileId ?? null;
    return this.tx.run(async () => {
      await this.schedule.lock(tenantId);
      if (instructorProfileId) {
        await this.resources.assertCanTeach(plan, instructorProfileId);
      }
      if (vehicleId) {
        await this.resources.reserveVehicle(plan, vehicleId, period);
      }
      const id = await this.practical.createSession({
        ...plan,
        scheduledStartAt: period.startsAt,
        scheduledEndAt: period.endsAt,
        vehicleId,
        capacity: input.capacity ?? null,
        location: optional(input.location),
        notes: optional(input.notes),
        createdByTenantUserId: actor.id,
      });
      const session = { id, branchId: branch.id };
      await this.access.record(actor, session, meta, {
        action: TenantAuditAction.PRACTICAL_SESSION_CREATED,
        metadata: {
          vehicleClassCode: vehicleClass.code,
          scheduledStartAt: period.startsAt,
          scheduledEndAt: period.endsAt,
          capacity: input.capacity ?? null,
          vehicleId,
        },
      });
      if (instructorProfileId) {
        const assignment = await this.offer(
          actor,
          id,
          1,
          instructorProfileId,
          optional(input.instructorNote),
        );
        // The assignment is written: leave the new session itself out.
        const warnings = await this.overlaps.instructorWarnings(
          actor,
          assignment.instructorTenantUserId,
          period,
          { excludeSessionId: id },
        );
        // The session has no id the client knows yet: bind to its branch.
        this.access.confirm(
          'PRACTICAL_SESSION_CREATE',
          [branch.id, instructorProfileId],
          warnings,
          input.acknowledgement,
        );
        await this.access.recordAcknowledged(
          actor,
          session,
          'PRACTICAL_SESSION_CREATE',
          warnings,
          meta,
        );
        await this.access.record(actor, session, meta, {
          action: TenantAuditAction.PRACTICAL_INSTRUCTOR_ASSIGNED,
          metadata: { instructorProfileId, revision: 1 },
        });
      }
      return id;
    });
  }

  /** Schedule, class, location, capacity and notes (SCHEDULED only). */
  async update(
    actor: AuthenticatedTenantUser,
    id: string,
    patch: SessionPatch,
    meta: RequestMeta,
  ): Promise<void> {
    await this.tx.run(async () => {
      const { session, assignment } = await this.editable(
        actor,
        id,
        patch.expectedRevision,
      );
      const change = await this.changedDetails(session, patch);
      if (Object.keys(change).length === 0) return;
      const period: Period = {
        startsAt: change.scheduledStartAt ?? session.scheduledStartAt,
        endsAt: change.scheduledEndAt ?? session.scheduledEndAt,
      };
      const moved =
        change.scheduledStartAt !== undefined ||
        change.scheduledEndAt !== undefined;
      const reclassified = change.vehicleClassId !== undefined;
      const material = moved || reclassified || change.location !== undefined;
      if (moved) {
        validateSchedule(period, this.clock.now());
        await this.bookings.lockOutstanding(session);
      }
      if (
        reclassified &&
        (await this.practical.sessionParticipants(actor.tenantId, id)).length
      ) {
        throw new AppError(
          'CONFLICT',
          'SESSION_CLASS_LOCKED',
          'The class can’t change once anyone was booked: use another session',
        );
      }
      const plan = {
        ...session,
        vehicleClassId: change.vehicleClassId ?? session.vehicleClassId,
      };
      const vehicle =
        session.vehicleId && (moved || reclassified)
          ? await this.resources.reserveVehicle(
              plan,
              session.vehicleId,
              period,
              id,
            )
          : null;
      const offered = isOutstanding(assignment) ? assignment : null;
      const warnings: TrainingWarning[] = [];
      if (offered && reclassified) {
        await this.resources.assertCanTeach(plan, offered.instructorProfileId);
      }
      if (offered && moved) {
        warnings.push(
          ...(await this.overlaps.instructorWarnings(
            actor,
            offered.instructorTenantUserId,
            period,
            { excludeSessionId: id },
          )),
        );
      }
      if (moved) {
        warnings.push(
          ...(await this.bookings.warningsForChange(
            actor,
            session,
            period,
            vehicle,
            true,
          )),
        );
      }
      if (change.capacity !== undefined) {
        warnings.push(
          ...(await this.capacityWarnings(
            session,
            change.capacity,
            offered,
            material,
          )),
        );
      }
      this.access.confirm(
        'PRACTICAL_SESSION_UPDATE',
        [id],
        warnings,
        patch.acknowledgement,
      );
      const revision = session.revision + (material ? 1 : 0);
      await this.practical.updateSession(actor.tenantId, id, {
        ...change,
        ...(material ? { revision } : {}),
      });
      await this.access.recordAcknowledged(
        actor,
        session,
        'PRACTICAL_SESSION_UPDATE',
        warnings,
        meta,
      );
      await this.access.record(actor, session, meta, {
        action: moved
          ? TenantAuditAction.PRACTICAL_SESSION_RESCHEDULED
          : TenantAuditAction.PRACTICAL_SESSION_UPDATED,
        metadata: {
          fields: Object.keys(change),
          revision,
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
            ? { capacity: { from: session.capacity, to: change.capacity } }
            : {}),
        },
      });
      if (material) {
        await this.reoffer(actor, session, assignment, revision, meta);
      }
    }, LONG_TX);
  }

  /** Assigns, changes or removes (null) the vehicle; SCHEDULED only. */
  async setVehicle(
    actor: AuthenticatedTenantUser,
    id: string,
    vehicleId: string | null,
    change: ResourceChange,
    meta: RequestMeta,
  ): Promise<void> {
    await this.tx.run(async () => {
      const { session, assignment } = await this.editable(
        actor,
        id,
        change.expectedRevision,
      );
      const previous = session.vehicleId;
      if (previous === vehicleId) return;
      const reason = previous
        ? requiredText(
            change.reason,
            'REASON_REQUIRED',
            'Give a reason for changing or removing the vehicle',
          )
        : optional(change.reason);
      const period = periodOf(session);
      if (vehicleId) await this.bookings.lockOutstanding(session);
      const vehicle = vehicleId
        ? await this.resources.reserveVehicle(session, vehicleId, period, id)
        : null;
      // A different vehicle may not suit everyone booked (e.g. automatic only).
      const warnings = vehicle
        ? await this.bookings.warningsForChange(
            actor,
            session,
            period,
            vehicle,
            false,
          )
        : [];
      this.access.confirm(
        'PRACTICAL_VEHICLE_SET',
        [id, vehicleId ?? ''],
        warnings,
        change.acknowledgement,
      );
      const revision = session.revision + 1;
      await this.practical.updateSession(actor.tenantId, id, {
        vehicleId,
        revision,
      });
      await this.access.recordAcknowledged(
        actor,
        session,
        'PRACTICAL_VEHICLE_SET',
        warnings,
        meta,
      );
      await this.access.record(actor, session, meta, {
        action: !previous
          ? TenantAuditAction.PRACTICAL_VEHICLE_ASSIGNED
          : vehicleId
            ? TenantAuditAction.PRACTICAL_VEHICLE_CHANGED
            : TenantAuditAction.PRACTICAL_VEHICLE_REMOVED,
        metadata: { from: previous, to: vehicleId, reason, revision },
      });
      await this.reoffer(actor, session, assignment, revision, meta);
    }, LONG_TX);
  }

  /**
   * Offers the session to an instructor, replaces or removes (null) them;
   * SCHEDULED only. Offering it again to someone who declined or withdrew
   * is a new offer: the earlier answer is kept.
   */
  async setInstructor(
    actor: AuthenticatedTenantUser,
    id: string,
    instructorProfileId: string | null,
    change: ResourceChange & { note?: string | null },
    meta: RequestMeta,
  ): Promise<void> {
    await this.tx.run(async () => {
      const { session, assignment } = await this.editable(
        actor,
        id,
        change.expectedRevision,
      );
      const same = assignment?.instructorProfileId === instructorProfileId;
      if (!assignment && !instructorProfileId) return;
      if (same && isOutstanding(assignment)) return;
      const reason = !assignment
        ? null
        : same
          ? (optional(change.reason) ?? 'Offered again')
          : requiredText(
              change.reason,
              'REASON_REQUIRED',
              'Give a reason for replacing or removing the instructor',
            );
      if (instructorProfileId) {
        await this.resources.assertCanTeach(session, instructorProfileId);
      }
      const revision = session.revision + (assignment ? 1 : 0);
      if (assignment) {
        await this.practical.supersedeAssignment(
          actor.tenantId,
          assignment.id,
          this.clock.now(),
          reason!,
        );
        await this.practical.updateSession(actor.tenantId, id, { revision });
      }
      if (instructorProfileId) {
        const offered = await this.offer(
          actor,
          id,
          revision,
          instructorProfileId,
          optional(change.note),
        );
        const warnings = await this.overlaps.instructorWarnings(
          actor,
          offered.instructorTenantUserId,
          periodOf(session),
          { excludeSessionId: id },
        );
        this.access.confirm(
          'PRACTICAL_INSTRUCTOR_SET',
          [id, instructorProfileId],
          warnings,
          change.acknowledgement,
        );
        await this.access.recordAcknowledged(
          actor,
          session,
          'PRACTICAL_INSTRUCTOR_SET',
          warnings,
          meta,
        );
      }
      await this.access.record(actor, session, meta, {
        action: !assignment
          ? TenantAuditAction.PRACTICAL_INSTRUCTOR_ASSIGNED
          : !instructorProfileId
            ? TenantAuditAction.PRACTICAL_INSTRUCTOR_REMOVED
            : same
              ? TenantAuditAction.PRACTICAL_INSTRUCTOR_REOFFERED
              : TenantAuditAction.PRACTICAL_INSTRUCTOR_REPLACED,
        metadata: {
          from: assignment?.instructorProfileId ?? null,
          to: instructorProfileId,
          reason,
          revision,
        },
      });
    });
  }

  /** The assigned instructor takes the session as it stands now. */
  async accept(
    actor: AuthenticatedTenantUser,
    id: string,
    revision: number,
    acknowledgement: WarningAcknowledgement | null | undefined,
    meta: RequestMeta,
  ): Promise<void> {
    await this.tx.run(async () => {
      const { session, assignment } = await this.answerable(
        actor,
        id,
        revision,
      );
      if (assignment.status === 'ACCEPTED') return; // a retry
      if (assignment.status !== 'PENDING_ACCEPTANCE') {
        throw alreadyAnswered(assignment);
      }
      if (isOverdue(session, this.clock.now())) {
        throw new AppError(
          'CONFLICT',
          'SESSION_OVERDUE',
          'This session’s time has passed: it must be rescheduled first',
        );
      }
      if (!session.vehicleId) {
        throw new AppError(
          'CONFLICT',
          'VEHICLE_REQUIRED',
          'The session has no vehicle yet: it can be accepted once it has one',
        );
      }
      const period = periodOf(session);
      await this.resources.assertCanTeach(
        session,
        assignment.instructorProfileId,
      );
      await this.resources.reserveVehicle(
        session,
        session.vehicleId,
        period,
        id,
      );
      const warnings = await this.overlaps.instructorWarnings(
        actor,
        actor.id,
        period,
        { excludeSessionId: id },
      );
      this.access.confirm(
        'PRACTICAL_ACCEPT',
        [id, assignment.id],
        warnings,
        acknowledgement,
      );
      await this.practical.respond(actor.tenantId, assignment.id, {
        status: 'ACCEPTED',
        at: this.clock.now(),
        byTenantUserId: actor.id,
        reason: null,
      });
      await this.access.recordAcknowledged(
        actor,
        session,
        'PRACTICAL_ACCEPT',
        warnings,
        meta,
      );
      await this.access.record(actor, session, meta, {
        action: TenantAuditAction.PRACTICAL_INSTRUCTOR_ACCEPTED,
        metadata: { assignmentId: assignment.id, revision },
      });
    });
  }

  /** Declines a pending offer, or withdraws an acceptance before the start. */
  async turnDown(
    actor: AuthenticatedTenantUser,
    id: string,
    revision: number,
    status: 'DECLINED' | 'WITHDRAWN',
    reason: string,
    meta: RequestMeta,
  ): Promise<void> {
    const text = requiredText(reason);
    await this.tx.run(async () => {
      const { session, assignment } = await this.answerable(
        actor,
        id,
        revision,
      );
      if (assignment.status === status) return; // a retry
      const from = status === 'DECLINED' ? 'PENDING_ACCEPTANCE' : 'ACCEPTED';
      if (assignment.status !== from) throw alreadyAnswered(assignment);
      await this.practical.respond(actor.tenantId, assignment.id, {
        status,
        at: this.clock.now(),
        byTenantUserId: actor.id,
        reason: text,
      });
      await this.access.record(actor, session, meta, {
        action:
          status === 'DECLINED'
            ? TenantAuditAction.PRACTICAL_INSTRUCTOR_DECLINED
            : TenantAuditAction.PRACTICAL_INSTRUCTOR_WITHDREW,
        metadata: { assignmentId: assignment.id, revision, reason: text },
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
    const text = requiredText(reason);
    await this.tx.run(async () => {
      const { session } = await this.access.lock(actor, id);
      assertSessionStatus(session, 'SCHEDULED');
      const cancelledBookings = await this.bookings.cancelBookingsOf(
        actor,
        session,
        text,
        meta,
      );
      await this.practical.updateSession(actor.tenantId, id, {
        status: 'CANCELLED',
        cancelledAt: this.clock.now(),
        cancelledByTenantUserId: actor.id,
        cancellationReason: text,
      });
      await this.access.record(actor, session, meta, {
        action: TenantAuditAction.PRACTICAL_SESSION_CANCELLED,
        metadata: { cancelledBookings, reason: text },
      });
    }, LONG_TX);
  }

  // -- reads ------------------------------------------------------------------

  async list(
    actor: AuthenticatedTenantUser,
    branch: WorkingBranch,
    query: {
      from?: Date;
      to?: Date;
      statuses?: PracticalSessionStatus[];
      vehicleClassCode?: string;
      vehicleId?: string;
      instructorProfileId?: string;
      assignment?: PracticalAssignmentStatus | 'UNASSIGNED';
      overdue?: boolean;
      bookable?: boolean;
    },
    page: { page: number; pageSize: number },
  ): Promise<SessionListing> {
    const now = this.clock.now();
    const { vehicleClassCode, overdue, bookable, ...rest } = query;
    const vehicleClassId = vehicleClassCode
      ? await this.resources.classIdOf(vehicleClassCode)
      : undefined;
    return this.listing(
      actor.tenantId,
      {
        ...rest,
        branchIds: [branch.id],
        vehicleClassId,
        ...(overdue !== undefined ? { overdueAt: { now, overdue } } : {}),
        ...(bookable ? { bookableAt: now } : {}),
      },
      page,
      now,
    );
  }

  /** Sessions currently assigned to the signed-in user, in any branch. */
  async mySessions(
    actor: AuthenticatedTenantUser,
    scope: MySessionsScope,
    page: { page: number; pageSize: number },
  ): Promise<SessionListing> {
    const now = this.clock.now();
    const branches = await this.branches.listAccessible(viewerOf(actor), {
      includeClosed: true,
    });
    return this.listing(
      actor.tenantId,
      {
        branchIds: branches.map((b) => b.id),
        instructorTenantUserId: actor.id,
        ...scopeFilter(scope, now),
      },
      page,
      now,
      scope === 'history',
    );
  }

  async detail(
    actor: AuthenticatedTenantUser,
    id: string,
  ): Promise<SessionDetail> {
    const { assignment } = await this.access.readable(actor, id);
    const { tenantId } = actor;
    const session = (await this.practical.sessionView(tenantId, id))!;
    const [item] = await this.withState(tenantId, [session]);
    const office = hasPermission(
      actor,
      TenantPermission.PRACTICAL_TRAINING_VIEW,
    );
    // An instructor who turned it down has no more business with the people
    // booked, and never sees colleagues' answers.
    const seesRoster = office || isOutstanding(assignment);
    const history = await this.practical.assignmentHistory(tenantId, id);
    return {
      ...item!,
      roster: seesRoster ? await this.practical.roster(tenantId, id) : [],
      assignments: office
        ? history
        : history.filter(
            (a) => a.instructorProfileId === assignment?.instructorProfileId,
          ),
      odometerCorrected:
        session.actualStartAt !== null &&
        session.vehicle !== null &&
        (await this.practical.odometerCorrectedBetween(
          tenantId,
          session.vehicle.id,
          session.actualStartAt,
          session.actualEndAt ?? this.clock.now(),
        )),
      now: this.clock.now(),
    };
  }

  /** The branch's vehicles of the class, with why any can't be reserved. */
  async eligibleVehicles(
    actor: AuthenticatedTenantUser,
    branch: WorkingBranch,
    query: { vehicleClassCode: string; period: Period; sessionId?: string },
  ) {
    validatePeriod(query.period);
    const vehicleClass = await this.resources.servedClass(
      actor.tenantId,
      branch.id,
      query.vehicleClassCode,
    );
    return this.vehicleCapability.candidatesDuring(
      actor.tenantId,
      branch.id,
      vehicleClass.id,
      query.period,
      query.sessionId,
    );
  }

  /** People who teach in the branch, with blockers and overlaps for the time. */
  async eligibleInstructors(
    actor: AuthenticatedTenantUser,
    branch: WorkingBranch,
    query: { vehicleClassCode: string; period: Period; sessionId?: string },
  ): Promise<
    {
      instructorProfileId: string;
      person: PersonRef;
      blocker: string | null;
      warnings: TrainingWarning[];
    }[]
  > {
    validatePeriod(query.period);
    const vehicleClass = await this.resources.servedClass(
      actor.tenantId,
      branch.id,
      query.vehicleClassCode,
    );
    const candidates = await this.instructors.candidatesFor(
      actor.tenantId,
      branch.id,
      vehicleClass.id,
    );
    const result = [];
    for (const { person, blocker } of candidates) {
      // Someone without a profile can't be assigned at all.
      if (!person.profile) continue;
      result.push({
        instructorProfileId: person.profile.id,
        person: { id: person.user.id, fullName: person.user.fullName },
        blocker,
        warnings: blocker
          ? []
          : await this.overlaps.instructorWarnings(
              actor,
              person.user.id,
              query.period,
              { excludeSessionId: query.sessionId },
            ),
      });
    }
    return result;
  }

  /** Counts and resource state for loaded sessions (batched). */
  async withState(
    tenantId: string,
    sessions: SessionView[],
  ): Promise<SessionItem[]> {
    const counts = await this.practical.sessionCounts(
      tenantId,
      sessions.map((s) => s.id),
    );
    const blockers = await this.resources.blockers(
      tenantId,
      sessions
        .filter((s) => s.status === 'SCHEDULED')
        .map((session) => ({ session, assignment: session.assignment })),
    );
    return sessions.map((session) => ({
      session,
      counts: counts.get(session.id)!,
      resourceBlocker: blockers.get(session.id) ?? null,
    }));
  }

  // -- helpers ----------------------------------------------------------------

  private async listing(
    tenantId: string,
    filter: SessionFilter,
    page: { page: number; pageSize: number },
    now: Date,
    newestFirst = false,
  ): Promise<SessionListing> {
    const { items, total } = await this.practical.listSessions(
      tenantId,
      filter,
      page,
      newestFirst,
    );
    return { items: await this.withState(tenantId, items), total, now };
  }

  /** Locks a SCHEDULED session for a change by the front office. */
  private async editable(
    actor: AuthenticatedTenantUser,
    id: string,
    expectedRevision: number | undefined,
  ): Promise<LockedSession> {
    const locked = await this.access.lock(actor, id);
    assertSessionStatus(locked.session, 'SCHEDULED');
    if (
      expectedRevision !== undefined &&
      expectedRevision !== locked.session.revision
    ) {
      throw revisionConflict(locked.session.revision);
    }
    return locked;
  }

  /** Locks the session for its assigned instructor's answer. */
  private async answerable(
    actor: AuthenticatedTenantUser,
    id: string,
    revision: number,
  ): Promise<{ session: SessionRow; assignment: AssignmentRow }> {
    const { session, assignment } = await this.access.lock(actor, id);
    if (!isAssigned(actor, assignment)) {
      throw new AppError(
        'FORBIDDEN',
        'ASSIGNED_INSTRUCTOR_ONLY',
        'Only the instructor assigned to this session can answer',
      );
    }
    assertSessionStatus(session, 'SCHEDULED');
    if (
      revision !== session.revision ||
      // An answered offer of older details stays as history.
      (assignment!.status === 'PENDING_ACCEPTANCE' &&
        assignment!.sessionRevision !== session.revision)
    ) {
      throw revisionConflict(session.revision);
    }
    return { session, assignment: assignment! };
  }

  private async offer(
    actor: AuthenticatedTenantUser,
    sessionId: string,
    revision: number,
    instructorProfileId: string,
    note: string | null,
  ): Promise<AssignmentRow> {
    await this.practical.createAssignment({
      tenantId: actor.tenantId,
      sessionId,
      instructorProfileId,
      sessionRevision: revision,
      assignedByTenantUserId: actor.id,
      note,
    });
    return (await this.practical.currentAssignment(actor.tenantId, sessionId))!;
  }

  /**
   * After a material change: an open or accepted offer is replaced by one
   * for the new details. A declined or withdrawn one waits for staff.
   */
  private async reoffer(
    actor: AuthenticatedTenantUser,
    session: SessionRow,
    assignment: AssignmentRow | null,
    revision: number,
    meta: RequestMeta,
  ): Promise<void> {
    if (!isOutstanding(assignment)) return;
    await this.practical.supersedeAssignment(
      actor.tenantId,
      assignment.id,
      this.clock.now(),
      REOFFERED,
    );
    await this.offer(
      actor,
      session.id,
      revision,
      assignment.instructorProfileId,
      null,
    );
    await this.access.record(actor, session, meta, {
      action: TenantAuditAction.PRACTICAL_INSTRUCTOR_REOFFERED,
      metadata: {
        instructorProfileId: assignment.instructorProfileId,
        previousStatus: assignment.status,
        revision,
      },
    });
  }

  private async capacityWarnings(
    session: SessionRow,
    capacity: number | null,
    offered: AssignmentRow | null,
    material: boolean,
  ): Promise<TrainingWarning[]> {
    const enrolled = (
      await this.practical.sessionCounts(session.tenantId, [session.id])
    ).get(session.id)!.enrolled;
    if (capacity !== null && enrolled > capacity) {
      return [
        {
          code: 'CAPACITY_BELOW_ENROLMENT',
          message: `${enrolled} applicants are booked for ${capacity} places`,
          details: { capacity, currentParticipants: enrolled },
          facts: [capacity, enrolled],
        },
      ];
    }
    const raised =
      session.capacity !== null &&
      (capacity === null || capacity > session.capacity);
    // A material change asks the instructor again anyway.
    if (raised && offered?.status === 'ACCEPTED' && !material) {
      return [
        {
          code: 'CAPACITY_INCREASED_AFTER_ACCEPTANCE',
          message: `The instructor accepted ${session.capacity} places`,
          details: { acceptedCapacity: session.capacity, capacity },
          facts: [session.capacity, capacity],
        },
      ];
    }
    return [];
  }

  /** Only what actually changes (undefined = untouched). */
  private async changedDetails(
    session: SessionRow,
    patch: SessionPatch,
  ): Promise<SessionChange> {
    const change: SessionChange = {};
    for (const key of ['scheduledStartAt', 'scheduledEndAt'] as const) {
      const value = patch[key];
      if (value !== undefined && value.getTime() !== session[key].getTime()) {
        change[key] = value;
      }
    }
    for (const key of ['location', 'notes'] as const) {
      if (patch[key] === undefined) continue;
      const value = optional(patch[key]);
      if (value !== session[key]) change[key] = value;
    }
    if (patch.capacity !== undefined && patch.capacity !== session.capacity) {
      change.capacity = patch.capacity;
    }
    if (patch.vehicleClassCode !== undefined) {
      const { id } = await this.resources.servedClass(
        session.tenantId,
        session.branchId,
        patch.vehicleClassCode,
      );
      if (id !== session.vehicleClassId) change.vehicleClassId = id;
    }
    return change;
  }
}

/** Offered or accepted: the instructor is (possibly) coming. */
function isOutstanding(
  assignment: AssignmentRow | null,
): assignment is AssignmentRow {
  return (
    assignment?.status === 'PENDING_ACCEPTANCE' ||
    assignment?.status === 'ACCEPTED'
  );
}

function periodOf(s: { scheduledStartAt: Date; scheduledEndAt: Date }): Period {
  return { startsAt: s.scheduledStartAt, endsAt: s.scheduledEndAt };
}

function validatePeriod(period: Period): void {
  if (period.startsAt >= period.endsAt) {
    throw new AppError(
      'BAD_REQUEST',
      'SESSION_TIMES_INVALID',
      'The session must end after it starts',
    );
  }
}

function optional(value: string | null | undefined): string | null {
  return value?.trim() || null;
}

function revisionConflict(revision: number): AppError {
  return new AppError(
    'CONFLICT',
    'SESSION_REVISION_CONFLICT',
    'The session changed since you loaded it: review the current details',
    { revision },
  );
}

function alreadyAnswered(assignment: AssignmentRow): AppError {
  return new AppError(
    'CONFLICT',
    'ASSIGNMENT_ALREADY_ANSWERED',
    `Not possible while the assignment is ${assignment.status}`,
    { status: assignment.status },
  );
}

function scopeFilter(
  scope: MySessionsScope,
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
    case 'awaiting':
      return { statuses: ['SCHEDULED'], assignment: 'PENDING_ACCEPTANCE' };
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
