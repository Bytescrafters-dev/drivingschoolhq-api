import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../common/clock/clock.js';
import { AppError } from '../../common/errors/app-error.js';
import type { RequestMeta } from '../../common/http/request-meta.js';
import { TransactionManager } from '../../prisma/transaction-manager.js';
import { TenantAuditAction } from '../../tenant/audit/common/tenant-audit-action.js';
import type { AuthenticatedTenantUser } from '../../tenant/auth/interfaces/authenticated-tenant-user.js';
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
  acknowledgedEntry,
  assertAcknowledged,
  type TrainingWarning,
  type WarningAcknowledgement,
} from '../training-schedule/domain/training-warnings.js';
import { TrainingOverlapsService } from '../training-schedule/training-overlaps.service.js';
import {
  checkCapacity,
  duplicateEnrolment,
  occupiedPeriod,
  isOverdue,
  LIVE_SESSION_STATUSES,
  overlaps,
  type Period,
} from './domain/session-rules.js';

import {
  type ParticipantRow,
  type SessionCounts,
  type SessionRow,
  type SessionView,
  THEORY_TRAINING_REPOSITORY,
  type TheoryTrainingRepository,
} from './interfaces/theory-training.repository.js';
import { TheoryProgressService } from './theory-progress.service.js';
import { TheorySessionAccess } from './theory-session-access.service.js';

export interface EnrolInput {
  requestId: string | null;
  applicationId: string;
  acknowledgeCapacityExceeded?: boolean;
  /** Overlaps with practical training. */
  acknowledgement?: WarningAcknowledgement | null;
}

export interface AvailableSessions {
  items: { session: SessionView; counts: SessionCounts }[];
  now: Date;
}

/**
 * Booking applications into theory sessions (Chunk 11C): one enrolment
 * use case behind every entry point (application dropdown, roster, bulk,
 * walk-in, reschedule). Runs under the tenant's training lock,
 * then the application lock, so overlap and capacity checks are race-free
 * and consistent with application closure.
 */
@Injectable()
export class TheoryBookingsService {
  constructor(
    @Inject(THEORY_TRAINING_REPOSITORY)
    private readonly theory: TheoryTrainingRepository,
    @Inject(LICENCE_APPLICATION_REPOSITORY)
    private readonly applications: LicenceApplicationRepository,
    private readonly sessions: TheorySessionAccess,
    private readonly access: ApplicationAccess,
    private readonly progress: TheoryProgressService,
    private readonly overlaps: TrainingOverlapsService,
    private readonly tx: TransactionManager,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** Books an application into an upcoming session (SCHEDULED, not overdue). */
  async enrol(
    actor: AuthenticatedTenantUser,
    sessionId: string,
    input: EnrolInput,
    meta: RequestMeta,
  ): Promise<string> {
    return this.tx.run(async () => {
      const session = await this.sessions.lockWritable(actor, sessionId);
      return this.enrolLocked(actor, session, input, meta, { walkIn: false });
    });
  }

  /** All-or-nothing: every application is checked before any is booked. */
  async enrolMany(
    actor: AuthenticatedTenantUser,
    sessionId: string,
    applicationIds: string[],
    acknowledgeCapacityExceeded: boolean,
    meta: RequestMeta,
    acknowledgement?: WarningAcknowledgement | null,
  ): Promise<string[]> {
    const ids = [...new Set(applicationIds)].sort();
    return this.tx.run(async () => {
      const session = await this.sessions.lockWritable(actor, sessionId);
      this.assertBookable(session, false);
      const errors: { applicationId: string; code: string; message: string }[] =
        [];
      const ready: {
        application: LockedApplication;
        stageId: string;
        cycle: number;
      }[] = [];
      for (const applicationId of ids) {
        try {
          const application = await this.lockApplication(
            actor,
            session,
            applicationId,
          );
          const { stageId, cycle } = await this.assertEligible(
            application,
            session,
            null,
          );
          ready.push({ application, stageId, cycle });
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
      const capacity = await this.capacityFor(
        session,
        ready.length,
        acknowledgeCapacityExceeded,
      );
      await this.acknowledge(
        actor,
        session,
        ready.map((r) => r.application),
        null,
        acknowledgement,
        meta,
      );
      const created: string[] = [];
      for (const r of ready) {
        created.push(
          await this.book(
            actor,
            session,
            r.application,
            r.stageId,
            r.cycle,
            meta,
            {
              walkIn: false,
              requestId: null,
              rescheduledFrom: null,
            },
          ),
        );
      }
      await this.recordCapacityOverride(actor, session, capacity, ids, meta);
      return created;
    });
  }

  /** Cancels one outstanding booking (before attendance). */
  async cancel(
    actor: AuthenticatedTenantUser,
    participantId: string,
    reason: string,
    meta: RequestMeta,
  ): Promise<ParticipantRow> {
    const text = required(reason);
    return this.tx.run(async () => {
      const { participant, session } = await this.lockParticipant(
        actor,
        participantId,
      );
      assertPending(participant);
      const application = await this.access.lockWritable(
        actor,
        participant.applicationId,
      );
      await this.cancelBooking(
        actor,
        session,
        participant,
        application.branchId,
        text,
        meta,
      );
      return (await this.theory.findParticipant(
        actor.tenantId,
        participant.id,
      ))!;
    });
  }

  /**
   * Moves an outstanding booking to another session: the target is
   * checked first; the original is cancelled only if the new booking is
   * made (one transaction).
   */
  async reschedule(
    actor: AuthenticatedTenantUser,
    participantId: string,
    targetSessionId: string,
    reason: string,
    acknowledgeCapacityExceeded: boolean,
    meta: RequestMeta,
    acknowledgement?: WarningAcknowledgement | null,
  ): Promise<string> {
    const text = required(reason);
    return this.tx.run(async () => {
      const { participant, session: source } = await this.lockParticipant(
        actor,
        participantId,
      );
      assertPending(participant);
      const target = await this.sessions.lockWritable(actor, targetSessionId);
      if (target.id === source.id) {
        throw duplicateEnrolment();
      }
      if (target.branchId !== source.branchId) {
        throw new AppError(
          'CONFLICT',
          'THEORY_SESSION_OTHER_BRANCH',
          'Bookings move only between sessions of the same branch',
        );
      }
      this.assertBookable(target, false);
      const application = await this.lockApplication(
        actor,
        target,
        participant.applicationId,
      );
      const { stageId, cycle } = await this.assertEligible(
        application,
        target,
        participant.sessionId,
      );
      const capacity = await this.capacityFor(
        target,
        1,
        acknowledgeCapacityExceeded,
      );
      await this.acknowledge(
        actor,
        target,
        [application],
        source.id,
        acknowledgement,
        meta,
      );
      await this.cancelBooking(
        actor,
        source,
        participant,
        application.branchId,
        text,
        meta,
      );
      const id = await this.book(
        actor,
        target,
        application,
        stageId,
        cycle,
        meta,
        {
          walkIn: false,
          requestId: null,
          rescheduledFrom: participant.id,
        },
      );
      await this.recordCapacityOverride(
        actor,
        target,
        capacity,
        [application.id],
        meta,
      );
      await this.access.record(
        actor,
        application.branchId,
        application.id,
        meta,
        {
          action: TenantAuditAction.THEORY_PARTICIPANT_RESCHEDULED,
          metadata: {
            fromParticipantId: participant.id,
            toParticipantId: id,
            fromSessionId: source.id,
            toSessionId: target.id,
          },
        },
      );
      return id;
    });
  }

  /** Upcoming sessions the application could be booked into (its branch). */
  async availableSessions(
    actor: AuthenticatedTenantUser,
    applicationId: string,
  ): Promise<AvailableSessions> {
    const application = await this.access.readable(actor, applicationId);
    const now = this.clock.now();
    const { items } = await this.theory.listSessions(
      actor.tenantId,
      {
        branchIds: [application.branch.id],
        statuses: ['SCHEDULED'],
        overdueAt: { now, overdue: false },
      },
      { page: 1, pageSize: 100 },
    );
    const counts = await this.theory.sessionCounts(
      actor.tenantId,
      items.map((s) => s.id),
    );
    return {
      items: items.map((session) => ({
        session,
        counts: counts.get(session.id)!,
      })),
      now,
    };
  }

  /** Open applications of the session's branch matching the search. */
  async eligibleApplications(
    actor: AuthenticatedTenantUser,
    sessionId: string,
    search: string | undefined,
    page: { page: number; pageSize: number },
  ): Promise<{ items: LicenceApplicationSummary[]; total: number }> {
    const session = await this.sessions.readable(actor, sessionId);
    return this.applications.list(
      actor.tenantId,
      {
        branchId: session.branchId,
        statuses: [...OPEN_STATUSES],
        search,
        sort: 'createdAt',
      },
      page,
    );
  }

  // -- used by the session and classroom services (lock held) ---------------

  /**
   * Books under an already locked session: SCHEDULED (normal) or
   * IN_PROGRESS (walk-in). Returns the booking id (an earlier one for a
   * retried request).
   */
  async enrolLocked(
    actor: AuthenticatedTenantUser,
    session: SessionRow,
    input: EnrolInput,
    meta: RequestMeta,
    options: { walkIn: boolean },
  ): Promise<string> {
    if (input.requestId) {
      const previous = await this.theory.findParticipantByRequest(
        actor.tenantId,
        input.requestId,
      );
      if (previous) {
        if (
          previous.sessionId !== session.id ||
          previous.applicationId !== input.applicationId
        ) {
          throw new AppError(
            'CONFLICT',
            'REQUEST_ID_REUSED',
            'This request id was already used for a different request',
          );
        }
        return previous.id;
      }
    }
    this.assertBookable(session, options.walkIn);
    const application = await this.lockApplication(
      actor,
      session,
      input.applicationId,
    );
    const { stageId, cycle } = await this.assertEligible(
      application,
      session,
      null,
    );
    const capacity = await this.capacityFor(
      session,
      1,
      input.acknowledgeCapacityExceeded ?? false,
    );
    await this.acknowledge(
      actor,
      session,
      [application],
      null,
      input.acknowledgement,
      meta,
    );
    const id = await this.book(
      actor,
      session,
      application,
      stageId,
      cycle,
      meta,
      {
        walkIn: options.walkIn,
        requestId: input.requestId,
        rescheduledFrom: null,
      },
    );
    await this.recordCapacityOverride(
      actor,
      session,
      capacity,
      [application.id],
      meta,
    );
    return id;
  }

  /**
   * Whether the application could be booked into the (locked) session now;
   * returns the blocking error code, or null.
   */
  async blockerFor(
    actor: AuthenticatedTenantUser,
    session: SessionRow,
    applicationId: string,
    walkIn: boolean,
  ): Promise<string | null> {
    try {
      this.assertBookable(session, walkIn);
      const application = await this.lockApplication(
        actor,
        session,
        applicationId,
      );
      await this.assertEligible(application, session, null);
      return null;
    } catch (error) {
      if (error instanceof AppError) return error.code;
      throw error;
    }
  }

  /** Every outstanding booking of the session is free over the new period. */
  async assertParticipantsFree(
    actor: AuthenticatedTenantUser,
    session: SessionRow,
    period: Period,
  ): Promise<void> {
    const participants = (
      await this.theory.sessionParticipants(actor.tenantId, session.id)
    ).filter((p) => p.attendanceStatus === 'PENDING');
    const clashing: string[] = [];
    for (const p of participants) {
      if (
        await this.clashes(actor.tenantId, p.applicationId, period, session.id)
      ) {
        clashing.push(p.id);
      }
    }
    if (clashing.length > 0) {
      throw new AppError(
        'CONFLICT',
        'APPLICATION_SCHEDULE_CONFLICT',
        `${clashing.length} booked applicant(s) have another training session at that time`,
        { participantIds: clashing },
      );
    }
  }

  /** Practical training the session's booked applicants have at that time. */
  async practicalOverlaps(
    actor: AuthenticatedTenantUser,
    session: SessionRow,
    period: Period,
  ): Promise<TrainingWarning[]> {
    const warnings: TrainingWarning[] = [];
    for (const p of await this.theory.sessionParticipants(
      actor.tenantId,
      session.id,
    )) {
      if (p.attendanceStatus !== 'PENDING') continue;
      const application = await this.applications.lock(
        actor.tenantId,
        p.applicationId,
      );
      warnings.push(
        ...(await this.practicalOverlap(actor, application!, period)),
      );
    }
    return warnings;
  }

  private practicalOverlap(
    actor: AuthenticatedTenantUser,
    application: LockedApplication,
    period: Period,
  ): Promise<TrainingWarning[]> {
    return this.overlaps.applicantWarnings(
      actor,
      { applicationId: application.id, customerId: application.customerId },
      period,
      { type: 'PRACTICAL' },
    );
  }

  /** Practical overlaps need an acknowledgement (audited); never a refusal. */
  private async acknowledge(
    actor: AuthenticatedTenantUser,
    session: SessionRow,
    applications: LockedApplication[],
    movingFromSessionId: string | null,
    answer: WarningAcknowledgement | null | undefined,
    meta: RequestMeta,
  ): Promise<void> {
    const period = occupiedPeriod(session, this.clock.now());
    const warnings: TrainingWarning[] = [];
    for (const application of applications) {
      warnings.push(
        ...(await this.practicalOverlap(actor, application, period)),
      );
    }
    const operation = movingFromSessionId
      ? 'THEORY_RESCHEDULE'
      : 'THEORY_ENROL';
    assertAcknowledged(
      operation,
      [session.id, ...applications.map((a) => a.id)],
      warnings,
      answer,
    );
    if (warnings.length > 0) {
      await this.sessions.record(
        actor,
        session,
        meta,
        acknowledgedEntry(operation, warnings),
      );
    }
  }

  /** Cancels the session's outstanding bookings (session cancellation). */
  async cancelBookingsOf(
    actor: AuthenticatedTenantUser,
    session: SessionRow,
    reason: string,
    meta: RequestMeta,
  ): Promise<number> {
    const pending = (
      await this.theory.sessionParticipants(actor.tenantId, session.id)
    ).filter((p) => p.attendanceStatus === 'PENDING');
    for (const p of pending) {
      await this.cancelBooking(
        actor,
        session,
        p,
        session.branchId,
        reason,
        meta,
      );
    }
    return pending.length;
  }

  /**
   * Cancels an application's outstanding bookings (closure, theory no
   * longer applicable). The application lock is held by the caller; shared
   * sessions and other applicants are untouched.
   */
  async cancelOutstandingFor(
    actor: AuthenticatedTenantUser,
    application: { id: string; branchId: string },
    reason: string,
    meta: RequestMeta,
  ): Promise<number> {
    const state = await this.progress.state(actor.tenantId, application.id);
    const outstanding = state.bookings.filter(
      (b) =>
        b.attendanceStatus === 'PENDING' &&
        LIVE_SESSION_STATUSES.includes(b.session.status),
    );
    const cancelled: string[] = [];
    for (const b of outstanding) {
      const changed = await this.theory.updateParticipant(
        actor.tenantId,
        b.id,
        {
          cancellation: {
            at: this.clock.now(),
            byTenantUserId: actor.id,
            reason,
          },
        },
        'PENDING',
      );
      if (!changed) continue;
      cancelled.push(b.id);
      await this.theory.addParticipantEvent({
        tenantId: actor.tenantId,
        applicationId: application.id,
        participantId: b.id,
        kind: 'CANCELLED',
        fromAttendance: 'PENDING',
        toAttendance: 'CANCELLED',
        notes: reason,
        actorTenantUserId: actor.id,
      });
    }
    if (cancelled.length > 0) {
      await this.access.record(
        actor,
        application.branchId,
        application.id,
        meta,
        {
          action: TenantAuditAction.THEORY_PARTICIPANT_CANCELLED,
          metadata: {
            participantIds: cancelled,
            reason: 'AUTOMATIC',
          },
        },
      );
      await this.progress.sync(actor.tenantId, application.id);
    }
    return cancelled.length;
  }

  // -- helpers ----------------------------------------------------------------

  private assertBookable(session: SessionRow, walkIn: boolean): void {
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
    if (session.status !== 'SCHEDULED') {
      throw new AppError(
        'CONFLICT',
        'SESSION_NOT_SCHEDULED',
        `Not possible while the session is ${session.status}`,
        { status: session.status },
      );
    }
    if (isOverdue(session, this.clock.now())) {
      throw new AppError(
        'CONFLICT',
        'SESSION_OVERDUE',
        'This session’s time has passed: reschedule it first',
      );
    }
  }

  /** Locks the application; it must belong to the session's branch. */
  private async lockApplication(
    actor: AuthenticatedTenantUser,
    session: SessionRow,
    applicationId: string,
  ): Promise<LockedApplication> {
    const application = await this.access.lockWritable(actor, applicationId);
    if (application.branchId !== session.branchId) throw applicationNotFound();
    return application;
  }

  /**
   * Open application, theory training applicable (required or offered),
   * current cycle not completed, no live booking in this session and no
   * overlapping live booking elsewhere.
   */
  private async assertEligible(
    application: LockedApplication,
    session: SessionRow,
    movingFromSessionId: string | null,
  ): Promise<{ stageId: string; cycle: number }> {
    if (!OPEN_STATUSES.includes(application.status)) {
      throw new AppError(
        'CONFLICT',
        'APPLICATION_NOT_OPEN',
        'Closed applications cannot book training',
        { status: application.status },
      );
    }
    const state = await this.progress.state(
      application.tenantId,
      application.id,
    );
    if (
      !state.stage ||
      (state.applicability !== 'REQUIRED' && state.applicability !== 'OPTIONAL')
    ) {
      throw new AppError(
        'CONFLICT',
        'THEORY_TRAINING_NOT_APPLICABLE',
        state.applicability === 'CONDITIONAL'
          ? 'Confirm the written test with the DMT first (theory training follows it)'
          : 'Written test training is not needed for this application',
        { applicability: state.applicability },
      );
    }
    if (state.progress.completion) {
      throw new AppError(
        'CONFLICT',
        'THEORY_TRAINING_ALREADY_COMPLETED',
        'Theory training is already complete: reopen it to book more training',
      );
    }
    if (
      state.bookings.some(
        (b) => b.sessionId === session.id && b.attendanceStatus !== 'CANCELLED',
      )
    ) {
      throw duplicateEnrolment();
    }
    const now = this.clock.now();
    const period = occupiedPeriod(session, now);
    const clash = state.bookings.some(
      (b) =>
        b.sessionId !== movingFromSessionId &&
        b.sessionId !== session.id &&
        (b.attendanceStatus === 'PENDING' ||
          b.attendanceStatus === 'ATTENDED') &&
        LIVE_SESSION_STATUSES.includes(b.session.status) &&
        overlaps(period, occupiedPeriod(b.session, now)),
    );
    if (clash) {
      throw new AppError(
        'CONFLICT',
        'APPLICATION_SCHEDULE_CONFLICT',
        'This applicant has another training session at that time',
      );
    }
    return { stageId: state.stage.id, cycle: state.progress.currentCycle };
  }

  private async clashes(
    tenantId: string,
    applicationId: string,
    period: Period,
    excludeSessionId: string,
  ): Promise<boolean> {
    const state = await this.progress.state(tenantId, applicationId);
    const now = this.clock.now();
    return state.bookings.some(
      (b) =>
        b.sessionId !== excludeSessionId &&
        (b.attendanceStatus === 'PENDING' ||
          b.attendanceStatus === 'ATTENDED') &&
        LIVE_SESSION_STATUSES.includes(b.session.status) &&
        overlaps(period, occupiedPeriod(b.session, now)),
    );
  }

  private async capacityFor(
    session: SessionRow,
    adding: number,
    acknowledged: boolean,
  ) {
    const enrolled =
      (await this.theory.sessionCounts(session.tenantId, [session.id])).get(
        session.id,
      )?.enrolled ?? 0;
    return checkCapacity(session.capacity, enrolled, adding, acknowledged);
  }

  private async recordCapacityOverride(
    actor: AuthenticatedTenantUser,
    session: SessionRow,
    capacity: ReturnType<typeof checkCapacity>,
    applicationIds: string[],
    meta: RequestMeta,
  ): Promise<void> {
    if (!capacity.exceeded) return;
    await this.sessions.record(actor, session, meta, {
      action: TenantAuditAction.THEORY_CAPACITY_OVERRIDE_ACKNOWLEDGED,
      metadata: {
        capacity: capacity.capacity,
        before: capacity.currentParticipants,
        after: capacity.resultingParticipants,
        applicationIds,
        acknowledgedAt: this.clock.now(),
      },
    });
  }

  private async book(
    actor: AuthenticatedTenantUser,
    session: SessionRow,
    application: LockedApplication,
    stageId: string,
    cycle: number,
    meta: RequestMeta,
    options: {
      walkIn: boolean;
      requestId: string | null;
      rescheduledFrom: string | null;
    },
  ): Promise<string> {
    const id = await this.theory.createParticipant({
      tenantId: actor.tenantId,
      sessionId: session.id,
      applicationId: application.id,
      applicationStageId: stageId,
      cycle,
      walkIn: options.walkIn,
      enrolledByTenantUserId: actor.id,
      rescheduledFromParticipantId: options.rescheduledFrom,
      clientRequestId: options.requestId,
    });
    await this.theory.addParticipantEvent({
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
        action: TenantAuditAction.THEORY_PARTICIPANT_ENROLLED,
        metadata: {
          sessionId: session.id,
          participantId: id,
          walkIn: options.walkIn,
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
    branchId: string,
    reason: string,
    meta: RequestMeta,
  ): Promise<void> {
    // Application before booking (the order closure and determination use).
    await this.applications.lock(actor.tenantId, participant.applicationId);
    const changed = await this.theory.updateParticipant(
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
    if (!changed) return;
    await this.theory.addParticipantEvent({
      tenantId: actor.tenantId,
      applicationId: participant.applicationId,
      participantId: participant.id,
      kind: 'CANCELLED',
      fromAttendance: 'PENDING',
      toAttendance: 'CANCELLED',
      notes: reason,
      actorTenantUserId: actor.id,
    });
    await this.access.record(actor, branchId, participant.applicationId, meta, {
      action: TenantAuditAction.THEORY_PARTICIPANT_CANCELLED,
      metadata: { sessionId: session.id, participantId: participant.id },
    });
    await this.progress.sync(actor.tenantId, participant.applicationId);
  }

  /** Locks the scheduling scope and loads the booking with its session. */
  async lockParticipant(
    actor: AuthenticatedTenantUser,
    participantId: string,
  ): Promise<{ participant: ParticipantRow; session: SessionRow }> {
    const found = await this.theory.findParticipant(
      actor.tenantId,
      participantId,
    );
    if (!found) throw participantNotFound();
    const session = await this.sessions.lockWritable(actor, found.sessionId);
    const participant = (await this.theory.findParticipant(
      actor.tenantId,
      participantId,
    ))!;
    return { participant, session };
  }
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

function required(value: string): string {
  const text = value.trim();
  if (!text)
    throw new AppError('BAD_REQUEST', 'REASON_REQUIRED', 'Give a reason');
  return text;
}

export function participantNotFound(): AppError {
  return new AppError(
    'NOT_FOUND',
    'THEORY_PARTICIPANT_NOT_FOUND',
    'Booking not found',
  );
}
