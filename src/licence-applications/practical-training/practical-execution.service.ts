import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../common/clock/clock.js';
import { AppError } from '../../common/errors/app-error.js';
import type { RequestMeta } from '../../common/http/request-meta.js';
import { OdometerSource } from '../../generated/prisma/enums.js';
import {
  LONG_TX,
  TransactionManager,
} from '../../prisma/transaction-manager.js';
import { TenantAuditAction } from '../../tenant/audit/common/tenant-audit-action.js';
import type { AuthenticatedTenantUser } from '../../tenant/auth/interfaces/authenticated-tenant-user.js';
import { currentHolder } from '../../tenant/vehicles/availability/booking-period.js';
import { VehicleAvailabilityService } from '../../tenant/vehicles/availability/vehicle-availability.service.js';
import type { Vehicle } from '../../tenant/vehicles/interfaces/vehicle.repository.js';
import { VehicleOdometerService } from '../../tenant/vehicles/vehicle-odometer.service.js';
import { ApplicationAccess } from '../applications/application-access.service.js';
import {
  LICENCE_APPLICATION_REPOSITORY,
  type LicenceApplicationRepository,
} from '../applications/interfaces/licence-application.repository.js';
import { assertSessionStatus } from '../training-schedule/domain/training-period.js';
import type {
  TrainingWarning,
  WarningAcknowledgement,
} from '../training-schedule/domain/training-warnings.js';
import { requiredText } from './domain/practical-errors.js';
import { acceptanceBlocker } from './domain/session-state.js';
import {
  PRACTICAL_TRAINING_REPOSITORY,
  type PracticalTrainingRepository,
  type SessionRow,
} from './interfaces/practical-training.repository.js';
import { PracticalAttendanceService } from './practical-attendance.service.js';
import { PracticalResourcesService } from './practical-resources.service.js';
import {
  type LockedSession,
  PracticalSessionAccess,
} from './practical-session-access.service.js';

/** Starting earlier than this before the planned time needs a confirmation. */
const EARLY_START_MS = 60 * 60_000;

/** A measured reading, or why there is none (never both, never a guess). */
export interface OdometerInput {
  odometerKm?: number | null;
  odometerException?: string | null;
}

export interface CompletionInput extends OdometerInput {
  markRemainingAbsent?: boolean;
  /** For people who came but never drove. */
  noDrivingReasons?: { participantId: string; reason: string }[];
  notes?: string | null;
}

/**
 * Starting and completing a practical session: only by the instructor who
 * accepted its current details, whatever anyone's role. The vehicle's
 * odometer history gets exactly one start and one end reading (or the
 * session records why there is none), in the same transaction. Repeating a
 * request changes nothing.
 */
@Injectable()
export class PracticalExecutionService {
  constructor(
    @Inject(PRACTICAL_TRAINING_REPOSITORY)
    private readonly practical: PracticalTrainingRepository,
    @Inject(LICENCE_APPLICATION_REPOSITORY)
    private readonly applications: LicenceApplicationRepository,
    private readonly sessions: PracticalSessionAccess,
    private readonly resources: PracticalResourcesService,
    private readonly attendance: PracticalAttendanceService,
    private readonly availability: VehicleAvailabilityService,
    private readonly odometer: VehicleOdometerService,
    private readonly access: ApplicationAccess,
    private readonly tx: TransactionManager,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** SCHEDULED → IN_PROGRESS. */
  async start(
    actor: AuthenticatedTenantUser,
    id: string,
    input: OdometerInput & { acknowledgement?: WarningAcknowledgement | null },
    meta: RequestMeta,
  ): Promise<void> {
    const reading = odometerOf(input);
    await this.tx.run(async () => {
      const locked = await this.sessions.lock(actor, id);
      const { session } = locked;
      const assignment = this.sessions.assertAcceptedInstructor(actor, locked);
      if (session.status === 'IN_PROGRESS') return; // a retry: keep the start
      assertSessionStatus(session, 'SCHEDULED');
      assertAccepted(locked);
      await this.resources.assertCanTeach(
        session,
        assignment.instructorProfileId,
      );
      const vehicle = await this.resources.lockVehicle(
        actor.tenantId,
        session.vehicleId!,
      );
      await this.resources.assertVehicleUsableNow(session, vehicle.id);
      const now = this.clock.now();
      const timing = unusualStart(session, now);
      this.sessions.confirm(
        'PRACTICAL_SESSION_START',
        [id],
        timing,
        input.acknowledgement,
      );
      await this.sessions.recordAcknowledged(
        actor,
        session,
        'PRACTICAL_SESSION_START',
        timing,
        meta,
      );
      // Early or late starts can't take the vehicle from another session.
      await this.availability.assertNotInTraining(actor.tenantId, vehicle.id);
      await this.availability.assertFreeForTraining(
        actor.tenantId,
        vehicle.id,
        {
          startsAt: now,
          endsAt: new Date(
            Math.max(session.scheduledEndAt.getTime(), now.getTime() + 1),
          ),
        },
        session.id,
      );
      const holder = currentHolder(
        await this.availability.open(actor.tenantId, vehicle.id),
      );
      const readingId = await this.record(
        actor,
        session,
        vehicle,
        reading.km,
        OdometerSource.TRAINING_SESSION_START,
        now,
      );
      await this.practical.updateSession(actor.tenantId, id, {
        status: 'IN_PROGRESS',
        actualStartAt: now,
        startedByTenantUserId: actor.id,
        vehicleAccessId: holder.kind === 'BRANCH' ? holder.booking.id : null,
        startOdometerReadingId: readingId,
        startOdometerException: reading.exception,
      });
      await this.sessions.record(actor, session, meta, {
        action: TenantAuditAction.PRACTICAL_SESSION_STARTED,
        metadata: {
          scheduledStartAt: session.scheduledStartAt,
          actualStartAt: now,
          minutesFromSchedule: Math.round(
            (now.getTime() - session.scheduledStartAt.getTime()) / 60_000,
          ),
          vehicleId: vehicle.id,
          odometerKm: reading.km,
          odometerException: reading.exception,
        },
      });
    });
  }

  /**
   * IN_PROGRESS → COMPLETED. Nobody may still be driving, everyone booked
   * needs their attendance (or `markRemainingAbsent`), and whoever came
   * without driving needs the reason. Missing feedback doesn't block.
   */
  async complete(
    actor: AuthenticatedTenantUser,
    id: string,
    input: CompletionInput,
    meta: RequestMeta,
  ): Promise<void> {
    const reading = odometerOf(input);
    await this.tx.run(async () => {
      const locked = await this.sessions.lock(actor, id);
      const { session } = locked;
      this.sessions.assertAcceptedInstructor(actor, locked);
      if (session.status === 'COMPLETED') return; // a retry: keep the end
      assertSessionStatus(session, 'IN_PROGRESS');
      const open = await this.practical.openTurnsOfSession(actor.tenantId, id);
      if (open.length > 0) {
        throw new AppError(
          'CONFLICT',
          'DRIVING_TURN_IN_PROGRESS',
          'Someone is still driving: end that turn first',
          {
            turns: open.map((t) => ({
              turnId: t.id,
              participantId: t.participantId,
              startedAt: t.startedAt,
            })),
          },
        );
      }
      const markedAbsent = await this.resolveAttendance(
        actor,
        session,
        input,
        meta,
      );
      const vehicle = await this.resources.lockVehicle(
        actor.tenantId,
        session.vehicleId!,
      );
      const now = this.clock.now();
      const lastTurn = await this.practical.latestTurnEnd(actor.tenantId, id);
      const end = new Date(
        Math.max(
          now.getTime(),
          session.actualStartAt!.getTime(),
          lastTurn?.getTime() ?? 0,
        ),
      );
      const readingId = await this.record(
        actor,
        session,
        vehicle,
        reading.km,
        OdometerSource.TRAINING_SESSION_END,
        end,
      );
      await this.practical.updateSession(actor.tenantId, id, {
        status: 'COMPLETED',
        actualEndAt: end,
        completedByTenantUserId: actor.id,
        endOdometerReadingId: readingId,
        endOdometerException: reading.exception,
        completionNotes: input.notes?.trim() || null,
      });
      await this.sessions.record(actor, session, meta, {
        action: TenantAuditAction.PRACTICAL_SESSION_COMPLETED,
        metadata: {
          actualEndAt: end,
          markedAbsent,
          odometerKm: reading.km,
          odometerException: reading.exception,
        },
      });
    }, LONG_TX);
  }

  private async resolveAttendance(
    actor: AuthenticatedTenantUser,
    session: SessionRow,
    input: CompletionInput,
    meta: RequestMeta,
  ): Promise<number> {
    const roster = await this.practical.sessionParticipants(
      actor.tenantId,
      session.id,
    );
    const pending = roster.filter((p) => p.attendanceStatus === 'PENDING');
    if (pending.length > 0 && !input.markRemainingAbsent) {
      throw new AppError(
        'CONFLICT',
        'PENDING_ATTENDANCE',
        `${pending.length} participant(s) have no attendance recorded`,
        { count: pending.length, participantIds: pending.map((p) => p.id) },
      );
    }
    const drove = new Set(
      (
        await this.practical.turnsOfParticipants(
          actor.tenantId,
          roster.map((p) => p.id),
        )
      ).map((t) => t.participantId),
    );
    const reasons = new Map(
      (input.noDrivingReasons ?? []).map((r) => [r.participantId, r.reason]),
    );
    const idle = roster.filter(
      (p) =>
        p.attendanceStatus === 'ATTENDED' &&
        !drove.has(p.id) &&
        !p.noDrivingReason,
    );
    const unexplained = idle.filter((p) => !reasons.get(p.id)?.trim());
    if (unexplained.length > 0) {
      throw new AppError(
        'CONFLICT',
        'NO_DRIVING_REASON_REQUIRED',
        'Record why these participants attended without driving',
        { participantIds: unexplained.map((p) => p.id) },
      );
    }
    for (const p of idle) {
      await this.attendance.writeNoDriving(
        actor,
        session,
        p,
        requiredText(reasons.get(p.id)),
        meta,
      );
    }
    let absent = 0;
    for (const p of pending) {
      const marked = await this.attendance.mark(
        actor,
        session,
        p,
        'ABSENT',
        null,
        null,
        meta,
      );
      if (marked) absent += 1;
    }
    return absent;
  }

  /** Adds the session's reading to the vehicle's own history. */
  private async record(
    actor: AuthenticatedTenantUser,
    session: SessionRow,
    vehicle: Vehicle,
    km: number | null,
    sourceType: OdometerSource,
    at: Date,
  ): Promise<string | null> {
    if (km === null) return null;
    // Never below the vehicle's current km. The start reading isn't a floor
    // of its own: the current km is lower only after an audited correction.
    const reading = await this.odometer.record(vehicle, {
      readingKm: km,
      recordedAt: at,
      sourceType,
      sourceId: session.id,
      recordedByTenantUserId: actor.id,
      notes: null,
    });
    return reading.id;
  }
}

/** A start can't be undone and holds the vehicle: confirm odd timing. */
function unusualStart(session: SessionRow, now: Date): TrainingWarning[] {
  const early =
    now.getTime() < session.scheduledStartAt.getTime() - EARLY_START_MS;
  if (!early && now < session.scheduledEndAt) return [];
  return [
    {
      code: 'UNUSUAL_START_TIME',
      message: early
        ? 'The session is planned for much later'
        : 'The session’s planned time has already passed',
      details: {
        scheduledStartAt: session.scheduledStartAt,
        scheduledEndAt: session.scheduledEndAt,
      },
      facts: [early, session.scheduledStartAt, session.scheduledEndAt],
    },
  ];
}

function odometerOf(input: OdometerInput): {
  km: number | null;
  exception: string | null;
} {
  const km = input.odometerKm ?? null;
  const exception = input.odometerException?.trim() || null;
  if ((km === null) === (exception === null)) {
    throw new AppError(
      'BAD_REQUEST',
      'ODOMETER_REQUIRED',
      'Give the odometer reading, or the reason it can’t be read',
    );
  }
  return { km, exception };
}

function assertAccepted({ session, assignment }: LockedSession): void {
  const blocker = acceptanceBlocker(session, assignment);
  if (blocker) {
    throw new AppError(
      'CONFLICT',
      blocker,
      'The session needs its vehicle and the instructor’s acceptance first',
    );
  }
}
