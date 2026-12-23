import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../common/clock/clock.js';
import { AppError } from '../../common/errors/app-error.js';
import type { RequestMeta } from '../../common/http/request-meta.js';
import type {
  TheoryAttendanceSource,
  TheoryTrainingOutcome,
} from '../../generated/prisma/enums.js';
import { TransactionManager } from '../../prisma/transaction-manager.js';
import type { SignedUrl } from '../../storage/interfaces/object-storage.js';
import { StorageService } from '../../storage/storage.service.js';
import { TenantAuditAction } from '../../tenant/audit/common/tenant-audit-action.js';
import type { AuthenticatedTenantUser } from '../../tenant/auth/interfaces/authenticated-tenant-user.js';
import { TenantPermission } from '../../tenant/permissions/tenant-permission.js';
import { tenantRoleHasPermissions } from '../../tenant/permissions/tenant-role-permissions.js';
import {
  ApplicationAccess,
  applicationNotFound,
} from '../applications/application-access.service.js';
import {
  type ApplicationScanView,
  LICENCE_APPLICATION_REPOSITORY,
  type LicenceApplicationRepository,
  OPEN_STATUSES,
} from '../applications/interfaces/licence-application.repository.js';
import { parseScanCode } from '../student-id/domain/scan-code.js';
import {
  TRAINING_SCHEDULE_REPOSITORY,
  type TrainingScheduleRepository,
} from '../training-schedule/interfaces/training-schedule.repository.js';
import type { WarningAcknowledgement } from '../training-schedule/domain/training-warnings.js';
import { assertSessionStatus } from './domain/session-rules.js';
import {
  type ParticipantRow,
  type SessionRow,
  THEORY_TRAINING_REPOSITORY,
  type TheoryTrainingRepository,
} from './interfaces/theory-training.repository.js';
import {
  participantNotFound,
  TheoryBookingsService,
} from './theory-bookings.service.js';
import {
  isApplicable,
  TheoryProgressService,
} from './theory-progress.service.js';
import {
  sessionNotFound,
  TheorySessionAccess,
} from './theory-session-access.service.js';
import { TheorySessionsService } from './theory-sessions.service.js';

export type ScanResult =
  'ATTENDED' | 'ALREADY_ATTENDED' | 'MARKED_ABSENT' | 'NOT_ENROLLED';

export interface ScanOutcome {
  result: ScanResult;
  participant: ParticipantRow | null;
  application: ApplicationScanView;
  photo: SignedUrl | null;
  /** NOT_ENROLLED: whether this user may add them as a walk-in now. */
  canWalkIn: boolean;
  walkInBlocker: string | null;
}

const has = (actor: AuthenticatedTenantUser, p: TenantPermission) =>
  tenantRoleHasPermissions(actor.role, [p]);

/**
 * Running a theory session (Chunk 11D/E): only the assigned trainer starts
 * and completes it (no administrative bypass); attendance (manual or QR)
 * and outcomes by the trainer or staff with THEORY_TRAINING_RECORD; audited
 * corrections. Every change re-derives the application's stage progress in
 * the same transaction.
 */
@Injectable()
export class TheoryClassroomService {
  constructor(
    @Inject(THEORY_TRAINING_REPOSITORY)
    private readonly theory: TheoryTrainingRepository,
    @Inject(TRAINING_SCHEDULE_REPOSITORY)
    private readonly schedule: TrainingScheduleRepository,
    @Inject(LICENCE_APPLICATION_REPOSITORY)
    private readonly applications: LicenceApplicationRepository,
    private readonly sessions: TheorySessionAccess,
    private readonly sessionService: TheorySessionsService,
    private readonly bookings: TheoryBookingsService,
    private readonly progress: TheoryProgressService,
    private readonly access: ApplicationAccess,
    private readonly storage: StorageService,
    private readonly tx: TransactionManager,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** SCHEDULED → IN_PROGRESS, by the assigned trainer only. */
  async start(
    actor: AuthenticatedTenantUser,
    id: string,
    meta: RequestMeta,
  ): Promise<void> {
    await this.tx.run(async () => {
      const session = await this.sessions.lockWritable(actor, id);
      this.assertAssignedTrainer(actor, session);
      if (session.status === 'IN_PROGRESS') return; // a retry: keep the start time
      assertSessionStatus(session, 'SCHEDULED');
      const eligible = await this.sessionService.eligibleTrainer(
        actor.tenantId,
        session.branchId,
        actor.id,
      );
      if (!eligible) {
        throw new AppError(
          'CONFLICT',
          'TRAINER_NOT_ELIGIBLE',
          'You can no longer train in this branch',
        );
      }
      if (
        (await this.theory.runningSessionsOf(actor.tenantId, actor.id)).length
      ) {
        throw new AppError(
          'CONFLICT',
          'TRAINER_ALREADY_IN_SESSION',
          'Complete your running session first',
        );
      }
      if (await this.schedule.openTurnOfInstructor(actor.tenantId, actor.id)) {
        throw new AppError(
          'CONFLICT',
          'INSTRUCTOR_DRIVING_IN_PROGRESS',
          'You are teaching a driving turn: end it first',
        );
      }
      const now = this.clock.now();
      await this.theory.updateSession(actor.tenantId, session.id, {
        status: 'IN_PROGRESS',
        actualStartAt: now,
        startedByTenantUserId: actor.id,
      });
      await this.sessions.record(actor, session, meta, {
        action: TenantAuditAction.THEORY_SESSION_STARTED,
        metadata: {
          scheduledStartAt: session.scheduledStartAt,
          actualStartAt: now,
          minutesFromSchedule: Math.round(
            (now.getTime() - session.scheduledStartAt.getTime()) / 60_000,
          ),
        },
      });
    });
  }

  /**
   * IN_PROGRESS → COMPLETED, by the assigned trainer only. Every booking
   * needs its attendance (or `markRemainingAbsent`); missing feedback
   * doesn't block.
   */
  async complete(
    actor: AuthenticatedTenantUser,
    id: string,
    markRemainingAbsent: boolean,
    meta: RequestMeta,
  ): Promise<void> {
    await this.tx.run(async () => {
      const session = await this.sessions.lockWritable(actor, id);
      this.assertAssignedTrainer(actor, session);
      if (session.status === 'COMPLETED') return; // a retry: keep the end time
      assertSessionStatus(session, 'IN_PROGRESS');
      const pending = (
        await this.theory.sessionParticipants(actor.tenantId, session.id)
      ).filter((p) => p.attendanceStatus === 'PENDING');
      if (pending.length > 0 && !markRemainingAbsent) {
        throw new AppError(
          'CONFLICT',
          'PENDING_ATTENDANCE',
          `${pending.length} participant(s) have no attendance recorded`,
          { count: pending.length, participantIds: pending.map((p) => p.id) },
        );
      }
      for (const p of pending) {
        await this.mark(actor, session, p, 'ABSENT', null, null, meta);
      }
      const now = this.clock.now();
      const end =
        session.actualStartAt && session.actualStartAt > now
          ? session.actualStartAt
          : now;
      await this.theory.updateSession(actor.tenantId, session.id, {
        status: 'COMPLETED',
        actualEndAt: end,
        completedByTenantUserId: actor.id,
      });
      await this.sessions.record(actor, session, meta, {
        action: TenantAuditAction.THEORY_SESSION_COMPLETED,
        metadata: { actualEndAt: end, markedAbsent: pending.length },
      });
    });
  }

  /** Manual attendance for one booking (session running). */
  async recordAttendance(
    actor: AuthenticatedTenantUser,
    participantId: string,
    status: 'ATTENDED' | 'ABSENT',
    absenceNotes: string | null,
    meta: RequestMeta,
  ): Promise<ParticipantRow> {
    return this.tx.run(async () => {
      const { participant, session } = await this.bookings.lockParticipant(
        actor,
        participantId,
      );
      this.assertCanRecord(actor, session);
      assertSessionStatus(session, 'IN_PROGRESS');
      if (participant.attendanceStatus !== status) {
        assertPending(participant);
        await this.mark(
          actor,
          session,
          participant,
          status,
          'MANUAL',
          absenceNotes,
          meta,
        );
      }
      return (await this.theory.findParticipant(
        actor.tenantId,
        participant.id,
      ))!;
    });
  }

  /** The same for several bookings (all-or-nothing). */
  async recordAttendanceMany(
    actor: AuthenticatedTenantUser,
    sessionId: string,
    participantIds: string[],
    status: 'ATTENDED' | 'ABSENT',
    meta: RequestMeta,
  ): Promise<number> {
    return this.tx.run(async () => {
      const session = await this.sessions.lockWritable(actor, sessionId);
      this.assertCanRecord(actor, session);
      assertSessionStatus(session, 'IN_PROGRESS');
      const roster = await this.theory.sessionParticipants(
        actor.tenantId,
        session.id,
      );
      const wanted = [...new Set(participantIds)].map((pid) => {
        const p = roster.find((r) => r.id === pid);
        if (!p) throw participantNotFound();
        return p;
      });
      const change = wanted.filter((p) => p.attendanceStatus !== status);
      const blocked = change.filter((p) => p.attendanceStatus !== 'PENDING');
      if (blocked.length > 0) {
        throw new AppError(
          'CONFLICT',
          'PARTICIPANT_NOT_PENDING',
          'Some bookings already have attendance or were cancelled',
          { participantIds: blocked.map((p) => p.id) },
        );
      }
      for (const p of change) {
        await this.mark(actor, session, p, status, 'MANUAL', null, meta);
      }
      return change.length;
    });
  }

  /**
   * QR check-in: identifies the application (its Student Training ID) in
   * the session's branch and marks it present when booked. Idempotent;
   * never enrols, never reverses an absence or a cancellation.
   */
  async scan(
    actor: AuthenticatedTenantUser,
    sessionId: string,
    code: string,
    meta: RequestMeta,
  ): Promise<ScanOutcome> {
    const application = await this.resolveCode(actor, sessionId, code);
    const outcome = await this.tx.run(async () => {
      const session = await this.sessions.lockWritable(actor, sessionId);
      this.assertCanRecord(actor, session);
      assertSessionStatus(session, 'IN_PROGRESS');
      const booking = (
        await this.theory.sessionParticipants(actor.tenantId, session.id)
      ).find(
        (p) =>
          p.applicationId === application.id &&
          p.attendanceStatus !== 'CANCELLED',
      );
      if (!booking) {
        const blocker = has(actor, TenantPermission.THEORY_TRAINING_MANAGE)
          ? await this.bookings.blockerFor(actor, session, application.id, true)
          : 'TENANT_PERMISSION_DENIED';
        return {
          result: 'NOT_ENROLLED' as const,
          participant: null,
          canWalkIn: blocker === null,
          walkInBlocker: blocker,
        };
      }
      if (booking.attendanceStatus === 'PENDING') {
        const marked = await this.mark(
          actor,
          session,
          booking,
          'ATTENDED',
          'QR',
          null,
          meta,
        );
        if (!marked) {
          // Cancelled meanwhile (the application was closed).
          return {
            result: 'NOT_ENROLLED' as const,
            participant: null,
            canWalkIn: false,
            walkInBlocker: 'BOOKING_CANCELLED',
          };
        }
        return {
          result: 'ATTENDED' as const,
          participant: (await this.theory.findParticipant(
            actor.tenantId,
            booking.id,
          ))!,
          canWalkIn: false,
          walkInBlocker: null,
        };
      }
      return {
        result:
          booking.attendanceStatus === 'ATTENDED'
            ? ('ALREADY_ATTENDED' as const)
            : ('MARKED_ABSENT' as const),
        participant: booking,
        canWalkIn: false,
        walkInBlocker: null,
      };
    });
    return {
      ...outcome,
      application,
      photo: application.applicant.photoFileId
        ? await this.storage.signedUrl(
            actor.tenantId,
            application.applicant.photoFileId,
            'inline',
          )
        : null,
    };
  }

  /** Adds an applicant to a running session (optionally present at once). */
  async walkIn(
    actor: AuthenticatedTenantUser,
    sessionId: string,
    input: {
      requestId: string;
      applicationId?: string;
      code?: string;
      markAttended?: boolean;
      acknowledgeCapacityExceeded?: boolean;
      acknowledgement?: WarningAcknowledgement | null;
    },
    meta: RequestMeta,
  ): Promise<string> {
    const applicationId = input.code
      ? (await this.resolveCode(actor, sessionId, input.code)).id
      : input.applicationId;
    if (!applicationId) {
      throw new AppError(
        'BAD_REQUEST',
        'VALIDATION_FAILED',
        'Send the application id or its scanned code',
      );
    }
    return this.tx.run(async () => {
      const session = await this.sessions.lockWritable(actor, sessionId);
      const id = await this.bookings.enrolLocked(
        actor,
        session,
        {
          requestId: input.requestId,
          applicationId,
          acknowledgeCapacityExceeded: input.acknowledgeCapacityExceeded,
          acknowledgement: input.acknowledgement,
        },
        meta,
        { walkIn: true },
      );
      if (input.markAttended) {
        const booking = (await this.theory.findParticipant(
          actor.tenantId,
          id,
        ))!;
        if (booking.attendanceStatus === 'PENDING') {
          await this.mark(
            actor,
            session,
            booking,
            'ATTENDED',
            input.code ? 'QR' : 'MANUAL',
            null,
            meta,
          );
        }
      }
      return id;
    });
  }

  /**
   * The school's assessment for an attended booking, with feedback; during
   * the session or after it. Changing it later is a correction.
   */
  async recordOutcome(
    actor: AuthenticatedTenantUser,
    participantId: string,
    outcome: TheoryTrainingOutcome,
    feedback: string,
    meta: RequestMeta,
  ): Promise<ParticipantRow> {
    const text = requiredFeedback(feedback);
    return this.tx.run(async () => {
      const { participant, session } = await this.bookings.lockParticipant(
        actor,
        participantId,
      );
      this.assertCanRecord(actor, session);
      assertAttendedSession(session);
      assertAttended(participant);
      if (participant.outcome !== null) {
        throw new AppError(
          'CONFLICT',
          'OUTCOME_ALREADY_RECORDED',
          'This outcome is recorded: correct it instead',
        );
      }
      const application = await this.openApplication(actor, participant);
      await this.applyOutcome(
        actor,
        application,
        participant,
        outcome,
        text,
        meta,
        null,
      );
      return (await this.theory.findParticipant(
        actor.tenantId,
        participant.id,
      ))!;
    });
  }

  /** ATTENDED ⇄ ABSENT, with a reason (going absent clears the outcome). */
  async correctAttendance(
    actor: AuthenticatedTenantUser,
    participantId: string,
    status: 'ATTENDED' | 'ABSENT',
    reason: string,
    meta: RequestMeta,
  ): Promise<ParticipantRow> {
    const text = requiredReason(reason);
    return this.tx.run(async () => {
      const { participant, session } = await this.bookings.lockParticipant(
        actor,
        participantId,
      );
      assertAttendedSession(session);
      const from = participant.attendanceStatus;
      if (from !== 'ATTENDED' && from !== 'ABSENT') {
        throw new AppError(
          'CONFLICT',
          'PARTICIPANT_NOT_ATTENDANCE_RECORDED',
          'Only recorded attendance can be corrected',
          { attendanceStatus: from },
        );
      }
      if (from === status) return participant;
      const application = await this.openApplication(actor, participant);
      const before = await this.progress.state(actor.tenantId, application.id);
      const changed = await this.theory.updateParticipant(
        actor.tenantId,
        participant.id,
        {
          attendance: {
            status,
            source: 'MANUAL',
            at: this.clock.now(),
            byTenantUserId: actor.id,
            absenceNotes: null,
          },
        },
        from,
      );
      if (!changed) throw participantNotFound();
      await this.theory.addParticipantEvent({
        tenantId: actor.tenantId,
        applicationId: application.id,
        participantId: participant.id,
        kind: 'ATTENDANCE_CORRECTED',
        fromAttendance: from,
        toAttendance: status,
        outcome: participant.outcome,
        notes: text,
        actorTenantUserId: actor.id,
      });
      await this.access.record(
        actor,
        application.branchId,
        application.id,
        meta,
        {
          action: TenantAuditAction.THEORY_ATTENDANCE_CORRECTED,
          metadata: {
            participantId: participant.id,
            from,
            to: status,
            outcomeCleared: status === 'ABSENT' && participant.outcome !== null,
          },
        },
      );
      await this.syncAndAudit(
        actor,
        application,
        before.progress.completion !== null,
        meta,
      );
      return (await this.theory.findParticipant(
        actor.tenantId,
        participant.id,
      ))!;
    });
  }

  /** Changes a recorded outcome/feedback, with a reason. */
  async correctOutcome(
    actor: AuthenticatedTenantUser,
    participantId: string,
    outcome: TheoryTrainingOutcome,
    feedback: string,
    reason: string,
    meta: RequestMeta,
  ): Promise<ParticipantRow> {
    const text = requiredFeedback(feedback);
    const why = requiredReason(reason);
    return this.tx.run(async () => {
      const { participant, session } = await this.bookings.lockParticipant(
        actor,
        participantId,
      );
      assertAttendedSession(session);
      assertAttended(participant);
      if (participant.outcome === null) {
        throw new AppError(
          'CONFLICT',
          'OUTCOME_NOT_RECORDED',
          'Record the outcome first',
        );
      }
      const application = await this.openApplication(actor, participant);
      await this.applyOutcome(
        actor,
        application,
        participant,
        outcome,
        text,
        meta,
        why,
      );
      return (await this.theory.findParticipant(
        actor.tenantId,
        participant.id,
      ))!;
    });
  }

  // -- helpers ----------------------------------------------------------------

  /** Only the assigned trainer; others learn why without a bypass. */
  private assertAssignedTrainer(
    actor: AuthenticatedTenantUser,
    session: SessionRow,
  ): void {
    if (session.trainerTenantUserId === actor.id) return;
    if (!has(actor, TenantPermission.THEORY_TRAINING_VIEW))
      throw sessionNotFound();
    if (!session.trainerTenantUserId) {
      throw new AppError(
        'CONFLICT',
        'TRAINER_REQUIRED',
        'Assign a trainer before the session starts',
      );
    }
    throw new AppError(
      'FORBIDDEN',
      'ASSIGNED_TRAINER_ONLY',
      'Only the assigned trainer can start or complete this session',
    );
  }

  /** The assigned trainer, or staff who record for any session. */
  private assertCanRecord(
    actor: AuthenticatedTenantUser,
    session: SessionRow,
  ): void {
    if (session.trainerTenantUserId === actor.id) return;
    if (has(actor, TenantPermission.THEORY_TRAINING_RECORD)) return;
    if (!has(actor, TenantPermission.THEORY_TRAINING_VIEW))
      throw sessionNotFound();
    throw new AppError(
      'FORBIDDEN',
      'TENANT_PERMISSION_DENIED',
      'Only the assigned trainer or authorised staff can record attendance',
    );
  }

  /** The application of the scanned code, in the session's branch. */
  private async resolveCode(
    actor: AuthenticatedTenantUser,
    sessionId: string,
    code: string,
  ): Promise<ApplicationScanView> {
    const scanIdentifier = parseScanCode(code);
    if (!scanIdentifier) {
      throw new AppError(
        'BAD_REQUEST',
        'SCAN_CODE_INVALID',
        'This is not a Student Training ID code',
      );
    }
    const session = await this.sessions.readable(actor, sessionId);
    const application = await this.applications.findScanView(
      actor.tenantId,
      session.branchId,
      { scanIdentifier },
    );
    if (!application) throw applicationNotFound();
    return application;
  }

  private async mark(
    actor: AuthenticatedTenantUser,
    session: SessionRow,
    participant: ParticipantRow,
    status: 'ATTENDED' | 'ABSENT',
    source: TheoryAttendanceSource | null,
    absenceNotes: string | null,
    meta: RequestMeta,
  ): Promise<boolean> {
    // Application before booking (the order closure and determination use).
    await this.applications.lock(actor.tenantId, participant.applicationId);
    const changed = await this.theory.updateParticipant(
      actor.tenantId,
      participant.id,
      {
        attendance: {
          status,
          source: status === 'ATTENDED' ? (source ?? 'MANUAL') : null,
          at: this.clock.now(),
          byTenantUserId: actor.id,
          absenceNotes: absenceNotes?.trim() || null,
        },
      },
      'PENDING',
    );
    if (!changed) return false; // cancelled meanwhile (application closed)
    await this.theory.addParticipantEvent({
      tenantId: actor.tenantId,
      applicationId: participant.applicationId,
      participantId: participant.id,
      kind: status,
      fromAttendance: 'PENDING',
      toAttendance: status,
      notes: absenceNotes?.trim() || null,
      actorTenantUserId: actor.id,
    });
    await this.access.record(
      actor,
      session.branchId,
      participant.applicationId,
      meta,
      {
        action:
          status === 'ATTENDED'
            ? TenantAuditAction.THEORY_PARTICIPANT_ATTENDED
            : TenantAuditAction.THEORY_PARTICIPANT_ABSENT,
        metadata: {
          sessionId: session.id,
          participantId: participant.id,
          source,
        },
      },
    );
    await this.progress.sync(actor.tenantId, participant.applicationId);
    return true;
  }

  /** Locks the application; outcomes need it open (closed cases are frozen). */
  private async openApplication(
    actor: AuthenticatedTenantUser,
    participant: ParticipantRow,
  ) {
    const application = await this.access.lockWritable(
      actor,
      participant.applicationId,
    );
    if (!OPEN_STATUSES.includes(application.status)) {
      throw new AppError(
        'CONFLICT',
        'APPLICATION_NOT_OPEN',
        'The application is closed; its training records are frozen',
        { status: application.status },
      );
    }
    return application;
  }

  private async applyOutcome(
    actor: AuthenticatedTenantUser,
    application: { id: string; branchId: string },
    participant: ParticipantRow,
    outcome: TheoryTrainingOutcome,
    feedback: string,
    meta: RequestMeta,
    correctionReason: string | null,
  ): Promise<void> {
    const before = await this.progress.state(actor.tenantId, application.id);
    const changed = await this.theory.updateParticipant(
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
    await this.theory.addParticipantEvent({
      tenantId: actor.tenantId,
      applicationId: application.id,
      participantId: participant.id,
      kind: correctionReason ? 'OUTCOME_CORRECTED' : 'OUTCOME_RECORDED',
      outcome,
      feedback,
      notes: correctionReason ?? null,
      actorTenantUserId: actor.id,
    });
    await this.access.record(
      actor,
      application.branchId,
      application.id,
      meta,
      {
        action: correctionReason
          ? TenantAuditAction.THEORY_TRAINING_OUTCOME_CORRECTED
          : TenantAuditAction.THEORY_TRAINING_OUTCOME_RECORDED,
        metadata: {
          participantId: participant.id,
          outcome,
          ...(correctionReason ? { previousOutcome: participant.outcome } : {}),
        },
      },
    );
    await this.syncAndAudit(
      actor,
      application,
      before.progress.completion !== null,
      meta,
    );
  }

  /** Re-derives the stage; audits a newly completed cycle. */
  private async syncAndAudit(
    actor: AuthenticatedTenantUser,
    application: { id: string; branchId: string },
    wasCompleted: boolean,
    meta: RequestMeta,
  ): Promise<void> {
    const after = await this.progress.sync(actor.tenantId, application.id);
    if (
      !wasCompleted &&
      after.progress.completion &&
      isApplicable(after.applicability)
    ) {
      await this.access.record(
        actor,
        application.branchId,
        application.id,
        meta,
        {
          action: TenantAuditAction.THEORY_TRAINING_COMPLETED,
          metadata: {
            cycle: after.progress.currentCycle,
            participantId: after.progress.completion.bookingId,
          },
        },
      );
    }
  }
}

function assertPending(participant: ParticipantRow): void {
  if (participant.attendanceStatus !== 'PENDING') {
    throw new AppError(
      'CONFLICT',
      'PARTICIPANT_NOT_PENDING',
      'This booking already has attendance or was cancelled (use a correction)',
      { attendanceStatus: participant.attendanceStatus },
    );
  }
}

function assertAttended(participant: ParticipantRow): void {
  if (participant.attendanceStatus !== 'ATTENDED') {
    throw new AppError(
      'CONFLICT',
      'PARTICIPANT_NOT_ATTENDED',
      'Outcomes are for participants who attended',
      { attendanceStatus: participant.attendanceStatus },
    );
  }
}

/** Outcomes and corrections: during or after the session, never before. */
function assertAttendedSession(session: SessionRow): void {
  if (session.status !== 'IN_PROGRESS' && session.status !== 'COMPLETED') {
    throw new AppError(
      'CONFLICT',
      'SESSION_NOT_STARTED',
      `Not possible while the session is ${session.status}`,
      { status: session.status },
    );
  }
}

function requiredFeedback(value: string): string {
  const text = value.trim();
  if (!text) {
    throw new AppError(
      'BAD_REQUEST',
      'FEEDBACK_REQUIRED',
      'Write feedback for the applicant',
    );
  }
  return text;
}

function requiredReason(value: string): string {
  const text = value.trim();
  if (!text)
    throw new AppError('BAD_REQUEST', 'REASON_REQUIRED', 'Give a reason');
  return text;
}
