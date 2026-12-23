import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../common/clock/clock.js';
import { AppError } from '../../common/errors/app-error.js';
import type { RequestMeta } from '../../common/http/request-meta.js';
import { businessToday } from '../../common/time/calendar-date.js';
import type {
  PracticalDrivingAuthorization,
  PracticalTrainingOutcome,
} from '../../generated/prisma/enums.js';
import { TransactionManager } from '../../prisma/transaction-manager.js';
import { TenantAuditAction } from '../../tenant/audit/common/tenant-audit-action.js';
import type { AuthenticatedTenantUser } from '../../tenant/auth/interfaces/authenticated-tenant-user.js';
import {
  VEHICLE_REPOSITORY,
  type VehicleRepository,
} from '../../tenant/vehicles/interfaces/vehicle.repository.js';
import { ApplicationAccess } from '../applications/application-access.service.js';
import type { LockedApplication } from '../applications/interfaces/licence-application.repository.js';
import { assertSessionStatus } from '../training-schedule/domain/training-period.js';
import {
  TRAINING_SCHEDULE_REPOSITORY,
  type TrainingScheduleRepository,
} from '../training-schedule/interfaces/training-schedule.repository.js';
import {
  EXISTING_LICENCE_CONDITION,
  turnSeconds,
} from './domain/driving-conditions.js';
import {
  participantNotFound,
  requestIdReused,
  requiredText,
  turnConflict,
  turnNotFound,
} from './domain/practical-errors.js';
import {
  type ParticipantRow,
  PRACTICAL_TRAINING_REPOSITORY,
  type PracticalTrainingRepository,
  type SessionRow,
  type TurnParties,
  type TurnRow,
} from './interfaces/practical-training.repository.js';
import {
  assertAttended,
  assertStarted,
  PracticalAttendanceService,
} from './practical-attendance.service.js';
import { PracticalBookingsService } from './practical-bookings.service.js';
import { PracticalProgressService } from './practical-progress.service.js';
import { PracticalReadinessService } from './practical-readiness.service.js';
import { PracticalResourcesService } from './practical-resources.service.js';
import { PracticalSessionAccess } from './practical-session-access.service.js';

export interface StartTurnInput {
  requestId: string;
  /** Also records a booked participant present. */
  markAttended?: boolean;
  /**
   * Permit not required: how the instructor checked the licence the
   * applicant already holds.
   */
  existingLicenceNote?: string | null;
  notes?: string | null;
}

/**
 * Who actually drives, and how it went. One turn is one person driving one
 * vehicle with one instructor; none of the three can be in two turns at
 * once (also enforced by the database). Times come from the server.
 *
 * Starting a turn needs everything recorded to allow it (no acknowledgement
 * gets past that); ending one only states a fact, so nothing that changed
 * meanwhile can keep a timer running.
 */
@Injectable()
export class PracticalDrivingService {
  constructor(
    @Inject(PRACTICAL_TRAINING_REPOSITORY)
    private readonly practical: PracticalTrainingRepository,
    @Inject(TRAINING_SCHEDULE_REPOSITORY)
    private readonly schedule: TrainingScheduleRepository,
    @Inject(VEHICLE_REPOSITORY) private readonly vehicles: VehicleRepository,
    private readonly sessions: PracticalSessionAccess,
    private readonly resources: PracticalResourcesService,
    private readonly bookings: PracticalBookingsService,
    private readonly attendance: PracticalAttendanceService,
    private readonly progress: PracticalProgressService,
    private readonly readiness: PracticalReadinessService,
    private readonly access: ApplicationAccess,
    private readonly tx: TransactionManager,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** Starts a driving turn now; the accepted instructor only. */
  async startTurn(
    actor: AuthenticatedTenantUser,
    participantId: string,
    input: StartTurnInput,
    meta: RequestMeta,
  ): Promise<string> {
    return this.tx.run(async () => {
      const { participant, ...locked } = await this.sessions.lockParticipant(
        actor,
        participantId,
      );
      const { session } = locked;
      const assignment = this.sessions.assertAcceptedInstructor(actor, locked);
      const previous = await this.practical.findTurnByRequest(
        actor.tenantId,
        input.requestId,
      );
      if (previous) {
        if (previous.participantId !== participant.id) throw requestIdReused();
        return previous.id;
      }
      assertSessionStatus(session, 'IN_PROGRESS');
      const application = await this.access.lockWritable(
        actor,
        participant.applicationId,
      );
      const state = await this.bookings.trainableClass(
        application,
        session.vehicleClassId,
        participant.applicationVehicleClassId,
      );
      if (participant.cycle !== state.progress.currentCycle) {
        throw new AppError(
          'CONFLICT',
          'BOOKING_OF_EARLIER_CYCLE',
          'This booking belongs to the training before it was reopened: book another session',
        );
      }
      const present = participant.attendanceStatus === 'ATTENDED';
      if (
        !present &&
        !(participant.attendanceStatus === 'PENDING' && input.markAttended)
      ) {
        assertAttended(participant);
      }
      await this.resources.assertCanTeach(
        session,
        assignment.instructorProfileId,
      );
      await this.resources.assertVehicleUsableNow(session, session.vehicleId!);
      const authorized = await this.authorize(
        application,
        participant,
        session,
        input.existingLicenceNote?.trim() || null,
      );
      const parties: TurnParties = {
        customerId: application.customerId,
        instructorProfileId: assignment.instructorProfileId,
        vehicleId: session.vehicleId!,
      };
      await this.assertNobodyDriving(actor, parties);

      if (!present) {
        const marked = await this.attendance.mark(
          actor,
          session,
          participant,
          'ATTENDED',
          'MANUAL',
          null,
          meta,
        );
        if (!marked) throw participantNotFound();
      } else if (participant.noDrivingReason) {
        // They do drive after all (the event keeps the earlier reason).
        await this.practical.updateParticipant(
          actor.tenantId,
          participant.id,
          { noDrivingReason: null },
          'ATTENDED',
        );
      }
      const id = await this.practical.createTurn({
        tenantId: actor.tenantId,
        sessionId: session.id,
        applicationId: application.id,
        participantId: participant.id,
        ...parties,
        startedAt: this.clock.now(),
        startedByTenantUserId: actor.id,
        ...authorized,
        notes: input.notes?.trim() || null,
        clientRequestId: input.requestId,
      });
      await this.practical.addParticipantEvent({
        tenantId: actor.tenantId,
        applicationId: application.id,
        participantId: participant.id,
        activityId: id,
        kind: 'TURN_STARTED',
        actorTenantUserId: actor.id,
      });
      await this.access.record(
        actor,
        application.branchId,
        application.id,
        meta,
        {
          action: TenantAuditAction.PRACTICAL_TURN_STARTED,
          metadata: {
            sessionId: session.id,
            participantId: participant.id,
            turnId: id,
            vehicleId: parties.vehicleId,
            instructorProfileId: parties.instructorProfileId,
            authorization: authorized.authorization,
            existingLicenceNote: authorized.existingLicenceNote,
          },
        },
      );
      await this.progress.sync(actor.tenantId, application.id);
      return id;
    });
  }

  /** Ends a turn now. Repeating it keeps the recorded end. */
  async endTurn(
    actor: AuthenticatedTenantUser,
    turnId: string,
    notes: string | null,
    meta: RequestMeta,
  ): Promise<void> {
    await this.tx.run(async () => {
      const { turn, participant, ...locked } = await this.lockTurn(
        actor,
        turnId,
      );
      this.sessions.assertAcceptedInstructor(actor, locked);
      if (turn.endedAt) return;
      const { session } = locked;
      await this.access.lockWritable(actor, participant.applicationId);
      const endedAt = new Date(
        Math.max(this.clock.now().getTime(), turn.startedAt.getTime()),
      );
      const durationSeconds = turnSeconds(turn.startedAt, endedAt);
      await this.practical.endTurn(actor.tenantId, turn.id, {
        endedAt,
        durationSeconds,
        byTenantUserId: actor.id,
        notes: notes?.trim() || null,
      });
      await this.practical.addParticipantEvent({
        tenantId: actor.tenantId,
        applicationId: turn.applicationId,
        participantId: turn.participantId,
        activityId: turn.id,
        kind: 'TURN_ENDED',
        actorTenantUserId: actor.id,
      });
      await this.access.record(
        actor,
        session.branchId,
        turn.applicationId,
        meta,
        {
          action: TenantAuditAction.PRACTICAL_TURN_ENDED,
          metadata: {
            sessionId: session.id,
            participantId: turn.participantId,
            turnId: turn.id,
            durationSeconds,
          },
        },
      );
      await this.progress.sync(actor.tenantId, turn.applicationId);
    });
  }

  /**
   * The assigned instructor's assessment, with feedback, once the person
   * has driven; during or after the session. Recorded again only after they
   * drove again (the earlier assessment stays in the history); anything
   * else is a correction.
   */
  async recordOutcome(
    actor: AuthenticatedTenantUser,
    participantId: string,
    outcome: PracticalTrainingOutcome,
    feedback: string,
    meta: RequestMeta,
  ): Promise<void> {
    const text = feedbackText(feedback);
    await this.tx.run(async () => {
      const { participant, ...locked } = await this.sessions.lockParticipant(
        actor,
        participantId,
      );
      this.sessions.assertAcceptedInstructor(actor, locked);
      assertStarted(locked.session);
      assertAttended(participant);
      const { due } = await this.assessable(actor, participant);
      if (!due) {
        throw new AppError(
          'CONFLICT',
          'OUTCOME_ALREADY_RECORDED',
          'This outcome is recorded: correct it instead',
        );
      }
      await this.writeOutcome(actor, participant, outcome, text, null, meta);
    });
  }

  /** Changes a recorded outcome/feedback, with a reason. */
  async correctOutcome(
    actor: AuthenticatedTenantUser,
    participantId: string,
    outcome: PracticalTrainingOutcome,
    feedback: string,
    reason: string,
    meta: RequestMeta,
  ): Promise<void> {
    const text = feedbackText(feedback);
    const why = requiredText(reason);
    await this.tx.run(async () => {
      const { participant, session } = await this.sessions.lockParticipant(
        actor,
        participantId,
      );
      assertStarted(session);
      if (participant.outcome === null) {
        throw new AppError(
          'CONFLICT',
          'OUTCOME_NOT_RECORDED',
          'There is no outcome to correct yet',
        );
      }
      const { due } = await this.assessable(actor, participant);
      if (due) {
        // A correction must not stand in for the missing new assessment.
        throw new AppError(
          'CONFLICT',
          'OUTCOME_PENDING',
          'They drove again since: the instructor must assess that first',
        );
      }
      await this.writeOutcome(actor, participant, outcome, text, why, meta);
    });
  }

  /**
   * Fixes the times of a finished turn, with a reason: inside the session,
   * and never overlapping another turn of the same applicant, instructor or
   * vehicle. Who drove what never changes.
   */
  async correctTurn(
    actor: AuthenticatedTenantUser,
    turnId: string,
    times: { startedAt: Date; endedAt: Date },
    reason: string,
    meta: RequestMeta,
  ): Promise<void> {
    const why = requiredText(reason);
    await this.tx.run(async () => {
      const { turn, participant, session } = await this.lockTurn(actor, turnId);
      if (!turn.endedAt) {
        throw new AppError(
          'CONFLICT',
          'DRIVING_TURN_IN_PROGRESS',
          'End the turn before correcting its times',
        );
      }
      const { startedAt, endedAt } = times;
      const latest = session.actualEndAt ?? this.clock.now();
      if (
        startedAt > endedAt ||
        startedAt < session.actualStartAt! ||
        endedAt > latest
      ) {
        throw new AppError(
          'BAD_REQUEST',
          'TURN_TIMES_INVALID',
          'The turn must lie within the session’s actual times',
          { sessionStartedAt: session.actualStartAt, sessionEndedAt: latest },
        );
      }
      if (
        startedAt.getTime() === turn.startedAt.getTime() &&
        endedAt.getTime() === turn.endedAt.getTime()
      ) {
        return;
      }
      const application = await this.attendance.openApplication(
        actor,
        participant,
      );
      // Which turns an assessment covered never changes by moving a turn.
      const assessedAt = participant.outcomeRecordedAt;
      if (
        assessedAt !== null &&
        startedAt > assessedAt !== turn.startedAt > assessedAt
      ) {
        throw new AppError(
          'BAD_REQUEST',
          'TURN_TIMES_INVALID',
          'The turn can’t move across the recorded assessment',
          { outcomeRecordedAt: assessedAt },
        );
      }
      const clashes = await this.practical.turnsOverlapping(
        actor.tenantId,
        turn,
        { startsAt: startedAt, endsAt: endedAt },
        turn.id,
      );
      if (clashes.length > 0) {
        throw new AppError(
          'CONFLICT',
          'TURN_TIMES_OVERLAP',
          'The applicant, instructor or vehicle was in another turn at that time',
          {
            // Times only: it may be another branch's session.
            conflicts: clashes.map((c) => ({
              startedAt: c.startedAt,
              endedAt: c.endedAt,
            })),
          },
        );
      }
      const durationSeconds = turnSeconds(startedAt, endedAt);
      await this.practical.correctTurn(actor.tenantId, turn.id, {
        startedAt,
        endedAt,
        durationSeconds,
      });
      await this.practical.addParticipantEvent({
        tenantId: actor.tenantId,
        applicationId: application.id,
        participantId: participant.id,
        activityId: turn.id,
        kind: 'TURN_CORRECTED',
        notes: why,
        previousStartedAt: turn.startedAt,
        previousEndedAt: turn.endedAt,
        actorTenantUserId: actor.id,
      });
      await this.access.record(
        actor,
        application.branchId,
        application.id,
        meta,
        {
          action: TenantAuditAction.PRACTICAL_TURN_CORRECTED,
          metadata: {
            turnId: turn.id,
            from: { startedAt: turn.startedAt, endedAt: turn.endedAt },
            to: { startedAt, endedAt },
            durationSeconds,
            reason: why,
          },
        },
      );
      await this.progress.sync(actor.tenantId, application.id);
    });
  }

  // -- helpers ----------------------------------------------------------------

  private async lockTurn(actor: AuthenticatedTenantUser, turnId: string) {
    const found = await this.practical.findTurn(actor.tenantId, turnId);
    if (!found) throw turnNotFound();
    try {
      const locked = await this.sessions.lockParticipant(
        actor,
        found.participantId,
      );
      const turn = (await this.practical.findTurn(
        actor.tenantId,
        turnId,
      )) as TurnRow;
      return { ...locked, turn };
    } catch (error) {
      if (error instanceof AppError && error.kind === 'NOT_FOUND') {
        throw turnNotFound();
      }
      throw error;
    }
  }

  /**
   * What lets them drive now. Every open condition refuses, with one
   * exception: when no learner permit is needed, the instructor states how
   * they checked the licence the applicant already holds.
   */
  private async authorize(
    application: LockedApplication,
    participant: ParticipantRow,
    session: SessionRow,
    existingLicenceNote: string | null,
  ): Promise<{
    authorization: PracticalDrivingAuthorization;
    existingLicenceNote: string | null;
    permitEntitlementId: string | null;
  }> {
    const readiness = await this.readiness.evaluate(
      application,
      participant.applicationVehicleClassId,
      businessToday(this.clock.now()),
      await this.vehicles.findById(session.tenantId, session.vehicleId!),
    );
    const conditions = readiness?.conditions ?? ['CLASS_NOT_ON_APPLICATION'];
    const onExistingLicence = conditions.includes(EXISTING_LICENCE_CONDITION);
    const blocking = conditions.filter((c) => c !== EXISTING_LICENCE_CONDITION);
    const permitEntitlementId = readiness?.permit.entitlementId ?? null;
    if (
      blocking.length > 0 ||
      (!onExistingLicence && permitEntitlementId === null)
    ) {
      throw new AppError(
        'CONFLICT',
        'DRIVING_NOT_AUTHORIZED',
        'The applicant can’t drive now: resolve the recorded conditions first',
        { conditions },
      );
    }
    if (!onExistingLicence) {
      return {
        authorization: 'LEARNER_PERMIT',
        existingLicenceNote: null,
        permitEntitlementId,
      };
    }
    if (!existingLicenceNote) {
      throw new AppError(
        'CONFLICT',
        'EXISTING_LICENCE_CONFIRMATION_REQUIRED',
        'No learner permit is needed here: note how you checked the applicant’s existing licence',
      );
    }
    return {
      authorization: 'EXISTING_LICENCE_CONFIRMED',
      existingLicenceNote,
      permitEntitlementId: null,
    };
  }

  private async assertNobodyDriving(
    actor: AuthenticatedTenantUser,
    parties: TurnParties,
  ): Promise<void> {
    const [open] = await this.practical.openTurnsOf(actor.tenantId, parties);
    if (open) {
      throw turnConflict(
        open.customerId === parties.customerId
          ? 'APPLICANT'
          : open.instructorProfileId === parties.instructorProfileId
            ? 'INSTRUCTOR'
            : 'VEHICLE',
      );
    }
    if (await this.schedule.runningTheoryOf(actor.tenantId, actor.id)) {
      throw new AppError(
        'CONFLICT',
        'INSTRUCTOR_TEACHING_THEORY',
        'You are teaching a theory session: complete it first',
      );
    }
  }

  /** They drove and nobody is driving on this booking; is feedback due? */
  private async assessable(
    actor: AuthenticatedTenantUser,
    participant: ParticipantRow,
  ): Promise<{ due: boolean }> {
    const turns = await this.practical.turnsOfParticipants(actor.tenantId, [
      participant.id,
    ]);
    if (turns.some((t) => t.endedAt === null)) {
      throw new AppError(
        'CONFLICT',
        'DRIVING_TURN_IN_PROGRESS',
        'End the driving turn before assessing it',
      );
    }
    if (turns.length === 0) {
      throw new AppError(
        'CONFLICT',
        'PARTICIPANT_HAS_NOT_DRIVEN',
        'Only someone who drove in the session can be assessed',
      );
    }
    const at = participant.outcomeRecordedAt;
    return { due: at === null || turns.some((t) => t.startedAt > at) };
  }

  private async writeOutcome(
    actor: AuthenticatedTenantUser,
    participant: ParticipantRow,
    outcome: PracticalTrainingOutcome,
    feedback: string,
    correctionReason: string | null,
    meta: RequestMeta,
  ): Promise<void> {
    const application = await this.attendance.openApplication(
      actor,
      participant,
    );
    const classId = participant.applicationVehicleClassId;
    const completionOf = (
      state: Awaited<ReturnType<PracticalProgressService['state']>>,
    ) => state.classes.find((c) => c.class.id === classId)!;
    const before = completionOf(
      await this.progress.state(actor.tenantId, application.id),
    );
    if (before.class.status !== 'ACTIVE') {
      throw new AppError(
        'CONFLICT',
        'APPLICATION_CLASS_NOT_ACTIVE',
        'This class is no longer in training on the application',
        { classStatus: before.class.status },
      );
    }
    const changed = await this.practical.updateParticipant(
      actor.tenantId,
      participant.id,
      {
        outcome: {
          outcome,
          feedback,
          at: this.clock.now(),
          byTenantUserId: actor.id,
        },
      },
      'ATTENDED',
    );
    if (!changed) throw participantNotFound();
    await this.practical.addParticipantEvent({
      tenantId: actor.tenantId,
      applicationId: application.id,
      participantId: participant.id,
      kind: correctionReason ? 'OUTCOME_CORRECTED' : 'OUTCOME_RECORDED',
      outcome,
      feedback,
      notes: correctionReason,
      actorTenantUserId: actor.id,
    });
    await this.access.record(
      actor,
      application.branchId,
      application.id,
      meta,
      {
        action: correctionReason
          ? TenantAuditAction.PRACTICAL_OUTCOME_CORRECTED
          : TenantAuditAction.PRACTICAL_OUTCOME_RECORDED,
        metadata: {
          participantId: participant.id,
          applicationVehicleClassId: classId,
          outcome,
          ...(participant.outcome
            ? { previousOutcome: participant.outcome }
            : {}),
          ...(correctionReason ? { reason: correctionReason } : {}),
        },
      },
    );
    const after = completionOf(
      await this.progress.sync(actor.tenantId, application.id),
    );
    if (!before.progress.completion && after.progress.completion) {
      await this.access.record(
        actor,
        application.branchId,
        application.id,
        meta,
        {
          action: TenantAuditAction.PRACTICAL_CLASS_COMPLETED,
          metadata: {
            applicationVehicleClassId: classId,
            cycle: after.progress.currentCycle,
            participantId: after.progress.completion.bookingId,
          },
        },
      );
    }
  }
}

function feedbackText(value: string): string {
  return requiredText(
    value,
    'FEEDBACK_REQUIRED',
    'Write feedback for the applicant',
  );
}
