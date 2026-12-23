import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../common/clock/clock.js';
import { AppError } from '../../common/errors/app-error.js';
import type { RequestMeta } from '../../common/http/request-meta.js';
import { businessToday } from '../../common/time/calendar-date.js';
import type { PracticalAttendanceSource } from '../../generated/prisma/enums.js';
import { TransactionManager } from '../../prisma/transaction-manager.js';
import type { SignedUrl } from '../../storage/interfaces/object-storage.js';
import { StorageService } from '../../storage/storage.service.js';
import { TenantAuditAction } from '../../tenant/audit/common/tenant-audit-action.js';
import type { AuthenticatedTenantUser } from '../../tenant/auth/interfaces/authenticated-tenant-user.js';
import { TenantPermission } from '../../tenant/permissions/tenant-permission.js';
import {
  VEHICLE_REPOSITORY,
  type VehicleRepository,
} from '../../tenant/vehicles/interfaces/vehicle.repository.js';
import {
  ApplicationAccess,
  applicationNotFound,
} from '../applications/application-access.service.js';
import {
  type ApplicationScanView,
  LICENCE_APPLICATION_REPOSITORY,
  type LicenceApplicationRepository,
  type LockedApplication,
  OPEN_STATUSES,
} from '../applications/interfaces/licence-application.repository.js';
import { parseScanCode } from '../student-id/domain/scan-code.js';
import {
  assertSessionStatus,
  type TrainingSessionStatus,
} from '../training-schedule/domain/training-period.js';
import type { WarningAcknowledgement } from '../training-schedule/domain/training-warnings.js';
import {
  participantNotFound,
  requiredText,
} from './domain/practical-errors.js';
import {
  type ParticipantRow,
  PRACTICAL_TRAINING_REPOSITORY,
  type PracticalTrainingRepository,
  type SessionRow,
} from './interfaces/practical-training.repository.js';
import { PracticalBookingsService } from './practical-bookings.service.js';
import { PracticalProgressService } from './practical-progress.service.js';
import {
  type DrivingReadiness,
  PracticalReadinessService,
} from './practical-readiness.service.js';
import {
  hasPermission,
  isAcceptedInstructor,
  type LockedSession,
  PracticalSessionAccess,
} from './practical-session-access.service.js';

export type PracticalScanResult =
  /** Booked; attendance not recorded yet (send `checkIn` to record it). */
  | 'ENROLLED'
  | 'CHECKED_IN'
  | 'ALREADY_CHECKED_IN'
  | 'MARKED_ABSENT'
  | 'NOT_ENROLLED';

export interface PracticalScanOutcome {
  result: PracticalScanResult;
  participant: ParticipantRow | null;
  application: ApplicationScanView;
  photo: SignedUrl | null;
  /** Driving readiness today, for this session's class and vehicle. */
  readiness: DrivingReadiness | null;
  /** NOT_ENROLLED: whether this user may add them as a walk-in now. */
  canWalkIn: boolean;
  walkInBlocker: string | null;
}

/**
 * Who came: manual or QR check-in, absences, walk-ins and attending without
 * driving. Being present is never driving, and never progress: turns are
 * started explicitly. A scan only identifies; it never books, and never
 * reverses an absence or a cancellation.
 */
@Injectable()
export class PracticalAttendanceService {
  constructor(
    @Inject(PRACTICAL_TRAINING_REPOSITORY)
    private readonly practical: PracticalTrainingRepository,
    @Inject(LICENCE_APPLICATION_REPOSITORY)
    private readonly applications: LicenceApplicationRepository,
    @Inject(VEHICLE_REPOSITORY) private readonly vehicles: VehicleRepository,
    private readonly sessions: PracticalSessionAccess,
    private readonly bookings: PracticalBookingsService,
    private readonly progress: PracticalProgressService,
    private readonly readiness: PracticalReadinessService,
    private readonly access: ApplicationAccess,
    private readonly storage: StorageService,
    private readonly tx: TransactionManager,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** Attendance for several bookings of a running session (all-or-nothing). */
  async record(
    actor: AuthenticatedTenantUser,
    sessionId: string,
    participantIds: string[],
    status: 'ATTENDED' | 'ABSENT',
    absenceNotes: string | null,
    meta: RequestMeta,
  ): Promise<void> {
    await this.tx.run(async () => {
      const locked = await this.sessions.lock(actor, sessionId);
      this.sessions.assertCanRecord(actor, locked);
      const { session } = locked;
      assertSessionStatus(session, 'IN_PROGRESS');
      const roster = await this.practical.sessionParticipants(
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
          'Attendance is already recorded, or the booking was cancelled (use a correction)',
          { participantIds: blocked.map((p) => p.id) },
        );
      }
      for (const p of change) {
        const marked = await this.mark(
          actor,
          session,
          p,
          status,
          'MANUAL',
          absenceNotes,
          meta,
        );
        if (!marked) throw participantNotFound();
      }
    });
  }

  /** Why someone who came didn't drive (they can simply be booked again). */
  async recordNoDriving(
    actor: AuthenticatedTenantUser,
    participantId: string,
    reason: string,
    meta: RequestMeta,
  ): Promise<void> {
    const text = requiredText(reason);
    await this.tx.run(async () => {
      const { participant, ...locked } = await this.sessions.lockParticipant(
        actor,
        participantId,
      );
      this.sessions.assertCanRecord(actor, locked);
      assertStarted(locked.session);
      assertAttended(participant);
      const turns = await this.practical.turnsOfParticipants(actor.tenantId, [
        participant.id,
      ]);
      if (turns.length > 0) {
        throw new AppError(
          'CONFLICT',
          'PARTICIPANT_HAS_DRIVEN',
          'This participant drove in the session',
        );
      }
      if (participant.noDrivingReason === text) return;
      await this.writeNoDriving(actor, locked.session, participant, text, meta);
    });
  }

  /**
   * Identifies the applicant (their Student Training ID) in the session's
   * branch. With `checkIn` it also records them present; repeating it keeps
   * the first arrival time.
   */
  async scan(
    actor: AuthenticatedTenantUser,
    sessionId: string,
    code: string,
    checkIn: boolean,
    meta: RequestMeta,
  ): Promise<PracticalScanOutcome> {
    const application = await this.resolveCode(actor, sessionId, code);
    const outcome = await this.tx.run(async () => {
      const locked = await this.sessions.lock(actor, sessionId);
      this.sessions.assertCanRecord(actor, locked);
      const { session } = locked;
      assertSessionStatus(session, 'IN_PROGRESS');
      const booking = await this.liveBooking(
        actor.tenantId,
        session.id,
        application.id,
      );
      if (!booking) {
        const blocker = await this.walkInBlocker(actor, locked, application.id);
        return {
          result: 'NOT_ENROLLED' as const,
          participant: null,
          canWalkIn: blocker === null,
          walkInBlocker: blocker,
          readiness: null,
        };
      }
      const same = {
        canWalkIn: false,
        walkInBlocker: null,
        readiness: await this.readinessOf(actor, session, booking),
      };
      if (booking.attendanceStatus !== 'PENDING' || !checkIn) {
        return {
          ...same,
          result: SCAN_RESULT[booking.attendanceStatus],
          participant: booking,
        };
      }
      const marked = await this.mark(
        actor,
        session,
        booking,
        'ATTENDED',
        'QR',
        null,
        meta,
      );
      return {
        ...same,
        // Not marked: cancelled meanwhile (the application was closed).
        result: marked ? ('CHECKED_IN' as const) : ('NOT_ENROLLED' as const),
        participant: marked
          ? await this.practical.findParticipant(actor.tenantId, booking.id)
          : null,
      };
    });
    const { photoFileId } = application.applicant;
    return {
      ...outcome,
      application,
      photo: photoFileId
        ? await this.storage.signedUrl(actor.tenantId, photoFileId, 'inline')
        : null,
    };
  }

  /**
   * Driving readiness of everyone still expected or present in a live
   * session: on its planned date, or today once it is running. Apart from
   * the detail, because it is evaluated live per person.
   */
  async rosterReadiness(
    actor: AuthenticatedTenantUser,
    sessionId: string,
  ): Promise<{ participantId: string; readiness: DrivingReadiness | null }[]> {
    const locked = await this.sessions.readable(actor, sessionId);
    const { session } = locked;
    // Medical and permit conditions: staff, or the instructor who accepted.
    if (
      !hasPermission(actor, TenantPermission.PRACTICAL_TRAINING_VIEW) &&
      !isAcceptedInstructor(actor, locked)
    ) {
      return [];
    }
    if (session.status !== 'SCHEDULED' && session.status !== 'IN_PROGRESS') {
      return [];
    }
    const date = businessToday(
      session.status === 'IN_PROGRESS'
        ? this.clock.now()
        : session.scheduledStartAt,
    );
    const vehicle = session.vehicleId
      ? await this.vehicles.findById(actor.tenantId, session.vehicleId)
      : null;
    const result = [];
    for (const p of await this.practical.sessionParticipants(
      actor.tenantId,
      session.id,
    )) {
      if (
        p.attendanceStatus !== 'PENDING' &&
        p.attendanceStatus !== 'ATTENDED'
      ) {
        continue;
      }
      const application = (await this.applications.findDetails(
        actor.tenantId,
        p.applicationId,
      ))!;
      result.push({
        participantId: p.id,
        readiness: await this.readiness.evaluate(
          {
            id: application.id,
            tenantId: actor.tenantId,
            status: application.status,
            applicationTypeVersionId: application.version.id,
            dmtApplicationDate: application.dmtApplicationDate,
          },
          p.applicationVehicleClassId,
          date,
          vehicle,
        ),
      });
    }
    return result;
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
      acknowledgement?: WarningAcknowledgement | null;
    },
    meta: RequestMeta,
  ): Promise<void> {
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
    await this.tx.run(async () => {
      const locked = await this.sessions.lock(actor, sessionId);
      this.sessions.assertCanManageRoster(actor, locked);
      const id = await this.bookings.enrolLocked(
        actor,
        locked,
        {
          requestId: input.requestId,
          applicationId,
          acknowledgement: input.acknowledgement,
        },
        meta,
        { walkIn: true },
      );
      // (A retry after the session ended changes nothing.)
      if (!input.markAttended || locked.session.status !== 'IN_PROGRESS') {
        return;
      }
      const booking = (await this.practical.findParticipant(
        actor.tenantId,
        id,
      ))!;
      if (booking.attendanceStatus !== 'PENDING') return;
      await this.mark(
        actor,
        locked.session,
        booking,
        'ATTENDED',
        input.code ? 'QR' : 'MANUAL',
        null,
        meta,
      );
    });
  }

  /** ATTENDED ⇄ ABSENT, with a reason; someone who drove was there. */
  async correct(
    actor: AuthenticatedTenantUser,
    participantId: string,
    status: 'ATTENDED' | 'ABSENT',
    reason: string,
    meta: RequestMeta,
  ): Promise<void> {
    const text = requiredText(reason);
    await this.tx.run(async () => {
      const { participant, session } = await this.sessions.lockParticipant(
        actor,
        participantId,
      );
      assertStarted(session);
      const from = participant.attendanceStatus;
      if (from !== 'ATTENDED' && from !== 'ABSENT') {
        throw new AppError(
          'CONFLICT',
          'PARTICIPANT_NOT_ATTENDANCE_RECORDED',
          'Only recorded attendance can be corrected',
          { attendanceStatus: from },
        );
      }
      if (from === status) return;
      const application = await this.openApplication(actor, participant);
      const turns = await this.practical.turnsOfParticipants(actor.tenantId, [
        participant.id,
      ]);
      if (turns.length > 0) {
        throw new AppError(
          'CONFLICT',
          'PARTICIPANT_HAS_DRIVEN',
          'This participant drove in the session, so they attended it',
        );
      }
      const changed = await this.practical.updateParticipant(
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
      await this.practical.addParticipantEvent({
        tenantId: actor.tenantId,
        applicationId: application.id,
        participantId: participant.id,
        kind: 'ATTENDANCE_CORRECTED',
        fromAttendance: from,
        toAttendance: status,
        notes: text,
        actorTenantUserId: actor.id,
      });
      await this.access.record(
        actor,
        application.branchId,
        application.id,
        meta,
        {
          action: TenantAuditAction.PRACTICAL_ATTENDANCE_CORRECTED,
          metadata: { participantId: participant.id, from, to: status },
        },
      );
      await this.progress.sync(actor.tenantId, application.id);
    });
  }

  // -- used by the execution services (training lock held) ------------------

  /** PENDING → ATTENDED/ABSENT; false when it was cancelled meanwhile. */
  async mark(
    actor: AuthenticatedTenantUser,
    session: SessionRow,
    participant: ParticipantRow,
    status: 'ATTENDED' | 'ABSENT',
    source: PracticalAttendanceSource | null,
    absenceNotes: string | null,
    meta: RequestMeta,
  ): Promise<boolean> {
    const notes = absenceNotes?.trim() || null;
    // Application before booking (the order closure and amendments use).
    await this.applications.lock(actor.tenantId, participant.applicationId);
    const changed = await this.practical.updateParticipant(
      actor.tenantId,
      participant.id,
      {
        attendance: {
          status,
          source: source ?? 'MANUAL',
          at: this.clock.now(),
          byTenantUserId: actor.id,
          absenceNotes: notes,
        },
      },
      'PENDING',
    );
    if (!changed) return false;
    await this.practical.addParticipantEvent({
      tenantId: actor.tenantId,
      applicationId: participant.applicationId,
      participantId: participant.id,
      kind: status,
      fromAttendance: 'PENDING',
      toAttendance: status,
      notes: status === 'ABSENT' ? notes : null,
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
            ? TenantAuditAction.PRACTICAL_PARTICIPANT_ATTENDED
            : TenantAuditAction.PRACTICAL_PARTICIPANT_ABSENT,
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

  async writeNoDriving(
    actor: AuthenticatedTenantUser,
    session: SessionRow,
    participant: ParticipantRow,
    reason: string,
    meta: RequestMeta,
  ): Promise<void> {
    await this.applications.lock(actor.tenantId, participant.applicationId);
    await this.practical.updateParticipant(
      actor.tenantId,
      participant.id,
      { noDrivingReason: reason },
      'ATTENDED',
    );
    await this.practical.addParticipantEvent({
      tenantId: actor.tenantId,
      applicationId: participant.applicationId,
      participantId: participant.id,
      kind: 'NO_DRIVING_RECORDED',
      notes: reason,
      actorTenantUserId: actor.id,
    });
    await this.access.record(
      actor,
      session.branchId,
      participant.applicationId,
      meta,
      {
        action: TenantAuditAction.PRACTICAL_NO_DRIVING_RECORDED,
        metadata: { sessionId: session.id, participantId: participant.id },
      },
    );
  }

  /** Locks the application; closed cases keep their records as they are. */
  async openApplication(
    actor: AuthenticatedTenantUser,
    participant: ParticipantRow,
  ): Promise<LockedApplication> {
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

  // -- helpers ----------------------------------------------------------------

  private async liveBooking(
    tenantId: string,
    sessionId: string,
    applicationId: string,
  ): Promise<ParticipantRow | undefined> {
    return (await this.practical.sessionParticipants(tenantId, sessionId)).find(
      (p) =>
        p.applicationId === applicationId && p.attendanceStatus !== 'CANCELLED',
    );
  }

  private async walkInBlocker(
    actor: AuthenticatedTenantUser,
    locked: LockedSession,
    applicationId: string,
  ): Promise<string | null> {
    try {
      this.sessions.assertCanManageRoster(actor, locked);
    } catch (error) {
      if (error instanceof AppError) return error.code;
      throw error;
    }
    return this.bookings.walkInBlocker(actor, locked, applicationId);
  }

  private async readinessOf(
    actor: AuthenticatedTenantUser,
    session: SessionRow,
    booking: ParticipantRow,
  ): Promise<DrivingReadiness | null> {
    const application = (await this.applications.lock(
      actor.tenantId,
      booking.applicationId,
    ))!;
    return this.readiness.evaluate(
      application,
      booking.applicationVehicleClassId,
      businessToday(this.clock.now()),
      session.vehicleId
        ? await this.vehicles.findById(actor.tenantId, session.vehicleId)
        : null,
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
    const locked = await this.sessions.readable(actor, sessionId);
    this.sessions.assertCanRecord(actor, locked);
    const application = await this.applications.findScanView(
      actor.tenantId,
      locked.session.branchId,
      { scanIdentifier },
    );
    if (!application) throw applicationNotFound();
    return application;
  }
}

const SCAN_RESULT = {
  PENDING: 'ENROLLED',
  ATTENDED: 'ALREADY_CHECKED_IN',
  ABSENT: 'MARKED_ABSENT',
  CANCELLED: 'NOT_ENROLLED',
} as const;

export function assertAttended(participant: ParticipantRow): void {
  if (participant.attendanceStatus !== 'ATTENDED') {
    throw new AppError(
      'CONFLICT',
      'PARTICIPANT_NOT_ATTENDED',
      'Only for participants who attended',
      { attendanceStatus: participant.attendanceStatus },
    );
  }
}

/** During or after the session, never before it. */
export function assertStarted(session: {
  status: TrainingSessionStatus;
}): void {
  if (session.status !== 'IN_PROGRESS' && session.status !== 'COMPLETED') {
    throw new AppError(
      'CONFLICT',
      'SESSION_NOT_STARTED',
      `Not possible while the session is ${session.status}`,
      { status: session.status },
    );
  }
}
