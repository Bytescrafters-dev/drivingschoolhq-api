import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../common/clock/clock.js';
import { AppError } from '../../common/errors/app-error.js';
import type { RequestMeta } from '../../common/http/request-meta.js';
import { businessToday } from '../../common/time/calendar-date.js';
import {
  LONG_TX,
  TransactionManager,
} from '../../prisma/transaction-manager.js';
import { TenantAuditAction } from '../../tenant/audit/common/tenant-audit-action.js';
import type { AuthenticatedTenantUser } from '../../tenant/auth/interfaces/authenticated-tenant-user.js';
import {
  VEHICLE_REPOSITORY,
  type Vehicle,
  type VehicleRepository,
} from '../../tenant/vehicles/interfaces/vehicle.repository.js';
import {
  ApplicationAccess,
  applicationNotFound,
} from '../applications/application-access.service.js';
import {
  LICENCE_APPLICATION_REPOSITORY,
  type LicenceApplicationRepository,
  type LicenceApplicationSummary,
  type LockedApplication,
  OPEN_STATUSES,
} from '../applications/interfaces/licence-application.repository.js';
import {
  occupiedPeriod,
  overlaps,
  type Period,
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
import {
  duplicateEnrolment,
  requestIdReused,
  requiredText,
} from './domain/practical-errors.js';
import { bookingBlocker } from './domain/session-state.js';
import {
  type ParticipantRow,
  PRACTICAL_TRAINING_REPOSITORY,
  type PracticalTrainingRepository,
  type SessionCounts,
  type SessionRow,
  type SessionView,
} from './interfaces/practical-training.repository.js';
import {
  PracticalProgressService,
  trains,
} from './practical-progress.service.js';
import { PracticalReadinessService } from './practical-readiness.service.js';
import { PracticalResourcesService } from './practical-resources.service.js';
import {
  isAssigned,
  type LockedSession,
  PracticalSessionAccess,
} from './practical-session-access.service.js';

export interface EnrolInput {
  requestId: string | null;
  applicationId: string;
  /** From the application side: must be the session's class. */
  applicationVehicleClassId?: string;
  acknowledgement?: WarningAcknowledgement | null;
}

/** Everything checked and ready to be written. */
interface Candidate {
  application: LockedApplication;
  applicationVehicleClassId: string;
  stageId: string;
  cycle: number;
  /** Driving conditions still open on the session's date. */
  conditions: string[];
}

export interface AvailableSession {
  session: SessionView;
  counts: SessionCounts;
  alreadyBooked: boolean;
  overlapsOtherTraining: boolean;
}

/**
 * Booking requested classes into practical sessions: one enrolment use case
 * behind every entry point (application, roster, bulk, walk-in, reschedule;
 * later customer self-service). Lock order: the tenant's training lock, then
 * the application.
 *
 * The class, stage, cycle and who booked are resolved here, never taken from
 * the request. Overlaps, capacity and open driving conditions are warnings
 * to acknowledge; a booking is a place in the session, not leave to drive.
 */
@Injectable()
export class PracticalBookingsService {
  constructor(
    @Inject(PRACTICAL_TRAINING_REPOSITORY)
    private readonly practical: PracticalTrainingRepository,
    @Inject(LICENCE_APPLICATION_REPOSITORY)
    private readonly applications: LicenceApplicationRepository,
    @Inject(TRAINING_SCHEDULE_REPOSITORY)
    private readonly schedule: TrainingScheduleRepository,
    @Inject(VEHICLE_REPOSITORY) private readonly vehicles: VehicleRepository,
    private readonly sessions: PracticalSessionAccess,
    private readonly resources: PracticalResourcesService,
    private readonly access: ApplicationAccess,
    private readonly progress: PracticalProgressService,
    private readonly readiness: PracticalReadinessService,
    private readonly overlaps: TrainingOverlapsService,
    private readonly tx: TransactionManager,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** Books an application into an upcoming, accepted session. */
  async enrol(
    actor: AuthenticatedTenantUser,
    sessionId: string,
    input: EnrolInput,
    meta: RequestMeta,
  ): Promise<string> {
    return this.tx.run(async () => {
      const locked = await this.sessions.lock(actor, sessionId);
      this.sessions.assertCanManageRoster(actor, locked);
      return this.enrolLocked(actor, locked, input, meta, { walkIn: false });
    });
  }

  /** All-or-nothing: every application is checked before any is booked. */
  async enrolMany(
    actor: AuthenticatedTenantUser,
    sessionId: string,
    applicationIds: string[],
    acknowledgement: WarningAcknowledgement | null | undefined,
    meta: RequestMeta,
  ): Promise<string[]> {
    const ids = [...new Set(applicationIds)].sort();
    return this.tx.run(async () => {
      const locked = await this.sessions.lock(actor, sessionId);
      this.sessions.assertCanManageRoster(actor, locked);
      await this.assertBookable(locked, false);
      const vehicle = await this.vehicleOf(locked.session);
      const errors: { applicationId: string; code: string; message: string }[] =
        [];
      const ready: Candidate[] = [];
      for (const applicationId of ids) {
        try {
          ready.push(
            await this.candidate(actor, locked.session, vehicle, applicationId),
          );
        } catch (error) {
          if (!(error instanceof AppError)) throw error;
          errors.push({
            applicationId,
            code: error.code,
            message: error.message,
          });
        }
      }
      if (errors.length > 0) {
        throw new AppError(
          'CONFLICT',
          'BULK_ENROLMENT_FAILED',
          'Some applications cannot be booked; nothing was booked',
          { errors },
        );
      }
      await this.confirmWarnings(
        actor,
        locked.session,
        ready,
        null,
        acknowledgement,
        meta,
      );
      const created: string[] = [];
      for (const candidate of ready) {
        created.push(
          await this.book(actor, locked, candidate, meta, {
            walkIn: false,
            requestId: null,
            rescheduledFrom: null,
          }),
        );
      }
      return created;
    }, LONG_TX);
  }

  /** Cancels one outstanding booking (before attendance). */
  async cancel(
    actor: AuthenticatedTenantUser,
    participantId: string,
    reason: string,
    meta: RequestMeta,
  ): Promise<ParticipantRow> {
    const text = requiredText(reason);
    return this.tx.run(async () => {
      const { participant, ...locked } = await this.sessions.lockParticipant(
        actor,
        participantId,
      );
      this.sessions.assertCanManageRoster(actor, locked);
      assertPending(participant);
      await this.cancelBooking(actor, locked.session, participant, text, meta);
      return (await this.practical.findParticipant(
        actor.tenantId,
        participant.id,
      ))!;
    });
  }

  /**
   * Moves an outstanding booking to another session of the same branch and
   * class: the target is checked first; the original is cancelled only if
   * the new booking is made (one transaction).
   */
  async reschedule(
    actor: AuthenticatedTenantUser,
    participantId: string,
    targetSessionId: string,
    reason: string,
    acknowledgement: WarningAcknowledgement | null | undefined,
    meta: RequestMeta,
  ): Promise<string> {
    const text = requiredText(reason);
    return this.tx.run(async () => {
      const { participant, ...source } = await this.sessions.lockParticipant(
        actor,
        participantId,
      );
      this.sessions.assertCanManageRoster(actor, source);
      assertPending(participant);
      const target = await this.sessions.lock(actor, targetSessionId);
      this.sessions.assertCanManageRoster(actor, target);
      if (target.session.id === source.session.id) throw duplicateEnrolment();
      if (
        target.session.branchId !== source.session.branchId ||
        target.session.vehicleClassId !== source.session.vehicleClassId
      ) {
        throw new AppError(
          'CONFLICT',
          'PRACTICAL_SESSION_NOT_COMPARABLE',
          'Bookings move only between sessions of the same branch and class',
        );
      }
      await this.assertBookable(target, false);
      const candidate = await this.candidate(
        actor,
        target.session,
        await this.vehicleOf(target.session),
        participant.applicationId,
      );
      await this.confirmWarnings(
        actor,
        target.session,
        [candidate],
        source.session.id,
        acknowledgement,
        meta,
      );
      await this.cancelBooking(actor, source.session, participant, text, meta);
      const id = await this.book(actor, target, candidate, meta, {
        walkIn: false,
        requestId: null,
        rescheduledFrom: participant.id,
      });
      await this.access.record(
        actor,
        candidate.application.branchId,
        candidate.application.id,
        meta,
        {
          action: TenantAuditAction.PRACTICAL_PARTICIPANT_RESCHEDULED,
          metadata: {
            fromParticipantId: participant.id,
            toParticipantId: id,
            fromSessionId: source.session.id,
            toSessionId: target.session.id,
          },
        },
      );
      return id;
    });
  }

  /** Open sessions of the application's branch for one requested class. */
  async availableSessions(
    actor: AuthenticatedTenantUser,
    applicationId: string,
    applicationVehicleClassId: string,
  ): Promise<{ items: AvailableSession[]; hasMore: boolean; now: Date }> {
    const application = await this.access.readable(actor, applicationId);
    const row = (
      await this.applications.listVehicleClasses(actor.tenantId, applicationId)
    ).find((c) => c.id === applicationVehicleClassId);
    if (!row) throw classNotFound();
    const now = this.clock.now();
    const { items, total } = await this.practical.listSessions(
      actor.tenantId,
      {
        branchIds: [application.branch.id],
        vehicleClassId: row.vehicleClassId,
        bookableAt: now,
      },
      { page: 1, pageSize: 100 },
    );
    const blockers = await this.resources.blockers(
      actor.tenantId,
      items.map((session) => ({ session, assignment: session.assignment })),
    );
    const open = items.filter(
      (s) =>
        bookingBlocker(s, s.assignment, now) === null && !blockers.get(s.id),
    );
    const hasMore = total > items.length;
    if (open.length === 0) return { items: [], hasMore, now };
    const counts = await this.practical.sessionCounts(
      actor.tenantId,
      open.map((s) => s.id),
    );
    const booked = new Set(
      (await this.practical.classParticipants(actor.tenantId, [row.id]))
        .filter((p) => p.attendanceStatus !== 'CANCELLED')
        .map((p) => p.sessionId),
    );
    const windows = await this.schedule.applicantWindows(
      actor.tenantId,
      application.customer.id,
      {
        startsAt: open[0]!.scheduledStartAt,
        endsAt: new Date(
          Math.max(...open.map((s) => s.scheduledEndAt.getTime())),
        ),
      },
    );
    return {
      items: open.map((session) => ({
        session,
        counts: counts.get(session.id)!,
        alreadyBooked: booked.has(session.id),
        overlapsOtherTraining: windows.some(
          (w) =>
            w.sessionId !== session.id &&
            overlaps(periodOf(session), occupiedPeriod(w, now)),
        ),
      })),
      hasMore,
      now,
    };
  }

  /** Open applications of the session's branch requesting its class. */
  async eligibleApplications(
    actor: AuthenticatedTenantUser,
    sessionId: string,
    search: string | undefined,
    page: { page: number; pageSize: number },
  ): Promise<{ items: LicenceApplicationSummary[]; total: number }> {
    const locked = await this.sessions.readable(actor, sessionId);
    this.sessions.assertCanManageRoster(actor, locked);
    const { code } = await this.resources.classById(
      locked.session.vehicleClassId,
    );
    return this.applications.list(
      actor.tenantId,
      {
        branchId: locked.session.branchId,
        statuses: [...OPEN_STATUSES],
        vehicleClassCode: code,
        search,
        sort: 'createdAt',
      },
      page,
    );
  }

  // -- used by the session and execution services (training lock held) -------

  /**
   * Books into an already locked session: SCHEDULED (normal) or IN_PROGRESS
   * (walk-in). Returns the booking id (the earlier one for a retry).
   */
  async enrolLocked(
    actor: AuthenticatedTenantUser,
    locked: LockedSession,
    input: EnrolInput,
    meta: RequestMeta,
    options: { walkIn: boolean },
  ): Promise<string> {
    const { session } = locked;
    if (input.requestId) {
      const previous = await this.practical.findParticipantByRequest(
        actor.tenantId,
        input.requestId,
      );
      if (previous) {
        if (
          previous.sessionId !== session.id ||
          previous.applicationId !== input.applicationId ||
          previous.walkIn !== options.walkIn
        ) {
          throw requestIdReused();
        }
        return previous.id;
      }
    }
    await this.assertBookable(locked, options.walkIn);
    const candidate = await this.candidate(
      actor,
      session,
      await this.vehicleOf(session),
      input.applicationId,
      input.applicationVehicleClassId,
    );
    await this.confirmWarnings(
      actor,
      session,
      [candidate],
      null,
      input.acknowledgement,
      meta,
    );
    return this.book(actor, locked, candidate, meta, {
      walkIn: options.walkIn,
      requestId: input.requestId,
      rescheduledFrom: null,
    });
  }

  /** Whether they could join the running session now: the blocking code. */
  async walkInBlocker(
    actor: AuthenticatedTenantUser,
    locked: LockedSession,
    applicationId: string,
  ): Promise<string | null> {
    try {
      await this.assertBookable(locked, true);
      await this.candidate(actor, locked.session, null, applicationId);
      return null;
    } catch (error) {
      if (error instanceof AppError) return error.code;
      throw error;
    }
  }

  /** Locks the applications still booked (before any vehicle is locked). */
  async lockOutstanding(session: SessionRow): Promise<void> {
    const ids = (
      await this.practical.sessionParticipants(session.tenantId, session.id)
    )
      .filter((p) => p.attendanceStatus === 'PENDING')
      .map((p) => p.applicationId)
      .sort();
    for (const id of ids) await this.applications.lock(session.tenantId, id);
  }

  /**
   * What a session change (new time or vehicle) would mean for the people
   * already booked: overlaps and driving conditions to review. Their
   * bookings always survive the change.
   */
  async warningsForChange(
    actor: AuthenticatedTenantUser,
    session: SessionRow,
    period: Period,
    vehicle: Vehicle | null,
    moved: boolean,
  ): Promise<TrainingWarning[]> {
    const warnings: TrainingWarning[] = [];
    for (const p of await this.practical.sessionParticipants(
      actor.tenantId,
      session.id,
    )) {
      if (p.attendanceStatus !== 'PENDING') continue;
      const application = (await this.applications.lock(
        actor.tenantId,
        p.applicationId,
      ))!;
      if (moved) {
        warnings.push(
          ...(await this.overlaps.applicantWarnings(
            actor,
            {
              applicationId: application.id,
              customerId: application.customerId,
            },
            period,
            { excludeSessionId: session.id },
          )),
        );
      }
      const conditions = await this.openConditions(
        application,
        p.applicationVehicleClassId,
        period,
        vehicle,
      );
      if (conditions.length > 0) {
        warnings.push(readinessWarning(application.id, conditions));
      }
    }
    return warnings;
  }

  /** Cancels the session's outstanding bookings (session cancellation). */
  async cancelBookingsOf(
    actor: AuthenticatedTenantUser,
    session: SessionRow,
    reason: string,
    meta: RequestMeta,
  ): Promise<number> {
    const pending = (
      await this.practical.sessionParticipants(actor.tenantId, session.id)
    ).filter((p) => p.attendanceStatus === 'PENDING');
    for (const p of pending) {
      await this.cancelBooking(actor, session, p, reason, meta);
    }
    return pending.length;
  }

  /**
   * An application closes, or some of its classes are withdrawn: refuses
   * while one of them is driving, then cancels their outstanding bookings.
   * The caller holds the application lock (which every booking and turn
   * change also takes); shared sessions and other applicants are untouched.
   */
  async cancelOutstandingFor(
    actor: AuthenticatedTenantUser,
    application: { id: string; branchId: string },
    applicationVehicleClassIds: string[],
    reason: string,
    meta: RequestMeta,
    options: { upcomingOnly?: boolean } = {},
  ): Promise<number> {
    let bookings = await this.practical.classParticipants(
      actor.tenantId,
      applicationVehicleClassIds,
    );
    if (options.upcomingOnly) {
      // Only sessions that haven't started: running or past ones (and any
      // driving in them) keep their bookings for attendance and feedback.
      const now = this.clock.now();
      const upcoming = new Set(
        (
          await this.practical.findSessions(actor.tenantId, [
            ...new Set(bookings.map((b) => b.sessionId)),
          ])
        )
          .filter((s) => s.status === 'SCHEDULED' && s.scheduledStartAt > now)
          .map((s) => s.id),
      );
      bookings = bookings.filter((b) => upcoming.has(b.sessionId));
    } else {
      const turns = await this.practical.turnsOfParticipants(
        actor.tenantId,
        bookings.map((b) => b.id),
      );
      if (turns.some((t) => t.endedAt === null)) {
        throw new AppError(
          'CONFLICT',
          'APPLICANT_DRIVING_IN_PROGRESS',
          'The applicant is driving right now: the instructor must end that turn first',
        );
      }
    }
    const cancelled: string[] = [];
    for (const b of bookings) {
      if (b.attendanceStatus !== 'PENDING') continue;
      if (await this.writeCancellation(actor, b, reason)) cancelled.push(b.id);
    }
    if (cancelled.length > 0) {
      await this.access.record(
        actor,
        application.branchId,
        application.id,
        meta,
        {
          action: TenantAuditAction.PRACTICAL_PARTICIPANT_CANCELLED,
          metadata: { participantIds: cancelled, reason: 'AUTOMATIC' },
        },
      );
      await this.progress.sync(actor.tenantId, application.id);
    }
    return cancelled.length;
  }

  // -- helpers ----------------------------------------------------------------

  private async assertBookable(
    { session, assignment }: LockedSession,
    walkIn: boolean,
  ): Promise<void> {
    if (walkIn) {
      if (session.status !== 'IN_PROGRESS') {
        throw new AppError(
          'CONFLICT',
          'SESSION_NOT_IN_PROGRESS',
          'Walk-ins join a session that is running',
          { status: session.status },
        );
      }
      return;
    }
    const blocker =
      bookingBlocker(session, assignment, this.clock.now()) ??
      (
        await this.resources.blockers(session.tenantId, [
          { session, assignment },
        ])
      ).get(session.id) ??
      null;
    if (blocker) {
      throw new AppError(
        'CONFLICT',
        'SESSION_NOT_BOOKABLE',
        BLOCKER_MESSAGE[blocker] ??
          'The session’s vehicle or instructor needs attention first',
        { blocker, status: session.status },
      );
    }
  }

  private async vehicleOf(session: SessionRow): Promise<Vehicle | null> {
    return session.vehicleId
      ? this.vehicles.findById(session.tenantId, session.vehicleId)
      : null;
  }

  /**
   * Locks the application (it must be open and of the session's branch) and
   * checks its class: requested, not licensed yet, trained by the school,
   * not already sufficient, and not booked into this session.
   */
  private async candidate(
    actor: AuthenticatedTenantUser,
    session: SessionRow,
    vehicle: Vehicle | null,
    applicationId: string,
    expectedClassId?: string,
  ): Promise<Candidate> {
    const application = await this.access.lockWritable(actor, applicationId);
    if (application.branchId !== session.branchId) throw applicationNotFound();
    const state = await this.trainableClass(
      application,
      session.vehicleClassId,
      expectedClassId,
    );
    const participants = await this.practical.classParticipants(
      actor.tenantId,
      [state.class.id],
    );
    if (
      participants.some(
        (p) => p.sessionId === session.id && p.attendanceStatus !== 'CANCELLED',
      )
    ) {
      throw duplicateEnrolment();
    }
    return {
      application,
      applicationVehicleClassId: state.class.id,
      stageId: state.stage!.id,
      cycle: state.progress.currentCycle,
      conditions: await this.openConditions(
        application,
        state.class.id,
        periodOf(session),
        vehicle,
      ),
    };
  }

  /** The application's class that may train now (bookings and turns). */
  async trainableClass(
    application: LockedApplication,
    vehicleClassId: string,
    expectedClassId?: string,
  ) {
    if (!OPEN_STATUSES.includes(application.status)) {
      throw new AppError(
        'CONFLICT',
        'APPLICATION_NOT_OPEN',
        'Closed applications cannot take training',
        { status: application.status },
      );
    }
    const state = (
      await this.progress.state(application.tenantId, application.id)
    ).classes.find((c) => c.class.vehicleClassId === vehicleClassId);
    if (
      !state ||
      (expectedClassId !== undefined && state.class.id !== expectedClassId)
    ) {
      throw new AppError(
        'CONFLICT',
        'SESSION_CLASS_MISMATCH',
        'The application does not request this session’s vehicle class',
      );
    }
    if (state.class.status !== 'ACTIVE') {
      throw new AppError(
        'CONFLICT',
        state.class.status === 'WITHDRAWN'
          ? 'APPLICATION_CLASS_WITHDRAWN'
          : 'APPLICATION_CLASS_COMPLETED',
        'This class is no longer in training on the application',
        { classStatus: state.class.status },
      );
    }
    if (!state.stage || !trains(state.applicability)) {
      throw new AppError(
        'CONFLICT',
        'PRACTICAL_TRAINING_NOT_APPLICABLE',
        'The school does not train this class on this application',
        { applicability: state.applicability },
      );
    }
    if (state.progress.completion) {
      throw new AppError(
        'CONFLICT',
        'PRACTICAL_TRAINING_ALREADY_COMPLETED',
        'This class was marked sufficient: reopen its training to continue',
      );
    }
    return state;
  }

  private async openConditions(
    application: LockedApplication,
    applicationVehicleClassId: string,
    period: Period,
    vehicle: Vehicle | null,
  ): Promise<string[]> {
    const readiness = await this.readiness.evaluate(
      application,
      applicationVehicleClassId,
      businessToday(period.startsAt),
      vehicle,
    );
    return readiness?.conditions ?? [];
  }

  /** Capacity, overlaps and driving conditions: acknowledged and audited. */
  private async confirmWarnings(
    actor: AuthenticatedTenantUser,
    session: SessionRow,
    candidates: Candidate[],
    movingFromSessionId: string | null,
    answer: WarningAcknowledgement | null | undefined,
    meta: RequestMeta,
  ): Promise<void> {
    const warnings: TrainingWarning[] = [];
    if (session.capacity !== null) {
      const enrolled = (
        await this.practical.sessionCounts(session.tenantId, [session.id])
      ).get(session.id)!.enrolled;
      const resulting = enrolled + candidates.length;
      if (resulting > session.capacity) {
        warnings.push({
          code: 'SESSION_CAPACITY_EXCEEDED',
          message: `This makes ${resulting} booked for ${session.capacity} places`,
          details: {
            capacity: session.capacity,
            currentParticipants: enrolled,
            resultingParticipants: resulting,
          },
          facts: [session.capacity, enrolled, resulting],
        });
      }
    }
    const period = occupiedPeriod(session, this.clock.now());
    for (const { application, conditions } of candidates) {
      warnings.push(
        ...(await this.overlaps.applicantWarnings(
          actor,
          { applicationId: application.id, customerId: application.customerId },
          period,
          {
            excludeSessionId: session.id,
            alsoExcludeSessionId: movingFromSessionId,
          },
        )),
      );
      if (conditions.length > 0) {
        warnings.push(readinessWarning(application.id, conditions));
      }
    }
    const operation = movingFromSessionId
      ? 'PRACTICAL_RESCHEDULE'
      : 'PRACTICAL_ENROL';
    this.sessions.confirm(
      operation,
      [session.id, ...candidates.map((c) => c.application.id)],
      warnings,
      answer,
    );
    await this.sessions.recordAcknowledged(
      actor,
      session,
      operation,
      warnings,
      meta,
    );
  }

  private async book(
    actor: AuthenticatedTenantUser,
    { session, assignment }: LockedSession,
    candidate: Candidate,
    meta: RequestMeta,
    options: {
      walkIn: boolean;
      requestId: string | null;
      rescheduledFrom: string | null;
    },
  ): Promise<string> {
    const { application } = candidate;
    const id = await this.practical.createParticipant({
      tenantId: actor.tenantId,
      sessionId: session.id,
      applicationId: application.id,
      applicationVehicleClassId: candidate.applicationVehicleClassId,
      applicationStageId: candidate.stageId,
      cycle: candidate.cycle,
      enrolmentSource: isAssigned(actor, assignment) ? 'INSTRUCTOR' : 'STAFF',
      walkIn: options.walkIn,
      conditional: candidate.conditions.length > 0,
      enrolledByTenantUserId: actor.id,
      rescheduledFromParticipantId: options.rescheduledFrom,
      clientRequestId: options.requestId,
    });
    await this.practical.addParticipantEvent({
      tenantId: actor.tenantId,
      applicationId: application.id,
      participantId: id,
      kind: options.walkIn ? 'WALKED_IN' : 'ENROLLED',
      toAttendance: 'PENDING',
      actorTenantUserId: actor.id,
    });
    await this.access.record(
      actor,
      application.branchId,
      application.id,
      meta,
      {
        action: TenantAuditAction.PRACTICAL_PARTICIPANT_ENROLLED,
        metadata: {
          sessionId: session.id,
          participantId: id,
          applicationVehicleClassId: candidate.applicationVehicleClassId,
          walkIn: options.walkIn,
          conditions: candidate.conditions,
        },
      },
    );
    await this.progress.sync(actor.tenantId, application.id);
    return id;
  }

  private async cancelBooking(
    actor: AuthenticatedTenantUser,
    session: SessionRow,
    participant: ParticipantRow,
    reason: string,
    meta: RequestMeta,
  ): Promise<void> {
    // Application before booking (the order closure and amendments use).
    await this.applications.lock(actor.tenantId, participant.applicationId);
    if (!(await this.writeCancellation(actor, participant, reason))) return;
    await this.access.record(
      actor,
      session.branchId,
      participant.applicationId,
      meta,
      {
        action: TenantAuditAction.PRACTICAL_PARTICIPANT_CANCELLED,
        metadata: { sessionId: session.id, participantId: participant.id },
      },
    );
    await this.progress.sync(actor.tenantId, participant.applicationId);
  }

  /** false: no longer outstanding (cancelled or marked meanwhile). */
  private async writeCancellation(
    actor: AuthenticatedTenantUser,
    participant: ParticipantRow,
    reason: string,
  ): Promise<boolean> {
    const changed = await this.practical.updateParticipant(
      actor.tenantId,
      participant.id,
      {
        cancellation: {
          at: this.clock.now(),
          byTenantUserId: actor.id,
          reason,
        },
      },
      'PENDING',
    );
    if (!changed) return false;
    await this.practical.addParticipantEvent({
      tenantId: actor.tenantId,
      applicationId: participant.applicationId,
      participantId: participant.id,
      kind: 'CANCELLED',
      fromAttendance: 'PENDING',
      toAttendance: 'CANCELLED',
      notes: reason,
      actorTenantUserId: actor.id,
    });
    return true;
  }
}

const BLOCKER_MESSAGE: Record<string, string> = {
  SESSION_NOT_SCHEDULED: 'Only upcoming sessions take bookings',
  SESSION_OVERDUE: 'This session’s time has passed: reschedule it first',
  SESSION_START_PASSED: 'This session’s start time has passed',
  VEHICLE_REQUIRED: 'Assign a vehicle to the session first',
  INSTRUCTOR_REQUIRED: 'Assign an instructor to the session first',
  INSTRUCTOR_ACCEPTANCE_PENDING:
    'The instructor has not accepted the session’s current details yet',
  INSTRUCTOR_DECLINED: 'The instructor declined the session',
  INSTRUCTOR_WITHDREW: 'The instructor withdrew from the session',
};

function readinessWarning(
  applicationId: string,
  conditions: string[],
): TrainingWarning {
  return {
    code: 'DRIVING_READINESS_REVIEW',
    message:
      'The applicant may not be allowed to drive on that date: resolve this before the session',
    details: { applicationId, conditions },
    facts: [applicationId, [...conditions].sort()],
  };
}

function periodOf(s: { scheduledStartAt: Date; scheduledEndAt: Date }): Period {
  return { startsAt: s.scheduledStartAt, endsAt: s.scheduledEndAt };
}

function assertPending(participant: ParticipantRow): void {
  if (participant.attendanceStatus !== 'PENDING') {
    throw new AppError(
      'CONFLICT',
      'PARTICIPANT_NOT_PENDING',
      'Only a booking whose attendance isn’t recorded yet can change',
      { attendanceStatus: participant.attendanceStatus },
    );
  }
}

export function classNotFound(): AppError {
  return new AppError(
    'NOT_FOUND',
    'APPLICATION_CLASS_NOT_FOUND',
    'This class is not on the application',
  );
}
