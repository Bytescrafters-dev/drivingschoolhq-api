import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../common/clock/clock.js';
import { AppError } from '../../common/errors/app-error.js';
import type { RequestMeta } from '../../common/http/request-meta.js';
import { businessToday, toIsoDate } from '../../common/time/calendar-date.js';
import type {
  MedicalRestrictionType,
  PracticalTestAttemptStatus,
  PracticalTestResult,
  PracticalTestReviewReason,
  PracticalTestVehicleSource,
} from '../../generated/prisma/enums.js';
import { TransactionManager } from '../../prisma/transaction-manager.js';
import { TenantAuditAction } from '../../tenant/audit/common/tenant-audit-action.js';
import type { AuthenticatedTenantUser } from '../../tenant/auth/interfaces/authenticated-tenant-user.js';
import type { WorkingBranch } from '../../tenant/branches/interfaces/working-branch.js';
import { TenantPermission } from '../../tenant/permissions/tenant-permission.js';
import { tenantRoleHasPermissions } from '../../tenant/permissions/tenant-role-permissions.js';
import { LicenceIssuanceService } from '../licence-issuance/licence-issuance.service.js';
import { VehicleCapabilityService } from '../../tenant/vehicles/vehicle-capability.service.js';
import { ApplicationAccess } from '../applications/application-access.service.js';
import {
  type LockedApplication,
  OPEN_STATUSES,
} from '../applications/interfaces/licence-application.repository.js';
import {
  ApplicationFinancesService,
  assertFresh,
} from '../finances/application-finances.service.js';
import {
  assertPriceAgreed,
  summarize,
} from '../finances/domain/financial-ledger.js';
import { parseLkr } from '../finances/domain/money.js';
import {
  APPLICATION_FINANCE_REPOSITORY,
  type ApplicationFinanceRepository,
} from '../finances/interfaces/application-finance.repository.js';
import type { ReadinessSubject } from '../learner-permits/learner-permit-readiness.service.js';
import {
  assertActualTestDate,
  assertAppointmentDate,
  assertPracticalTestTransition,
  assertTrialDayReached,
  normaliseRegistration,
} from './domain/attempt-rules.js';
import { vehicleRequirementUnmet } from './domain/practical-test-progress.js';
import {
  assertAcknowledged,
  type WarningAcknowledgement,
} from './domain/practical-test-warnings.js';
import {
  type AttemptChange,
  type AttemptRow,
  type AttemptView,
  type DetailFields,
  PRACTICAL_TEST_REPOSITORY,
  type PracticalTestRepository,
  type VehicleFields,
} from './interfaces/practical-test.repository.js';
import {
  type PracticalTestClassState,
  PracticalTestProgressService,
  type PracticalTestState,
} from './practical-test-progress.service.js';
import {
  type ClassTestReadiness,
  PracticalTestReadinessService,
} from './practical-test-readiness.service.js';

export interface DetailsInput {
  reportingTime?: string | null;
  location?: string | null;
  examinerName?: string | null;
  examReference?: string | null;
  notes?: string | null;
}

export interface VehicleInput {
  source: PracticalTestVehicleSource;
  vehicleId?: string | null;
  registrationNumber?: string | null;
  notes?: string | null;
}

export interface ScheduleItem extends DetailsInput {
  applicationVehicleClassId: string;
  scheduledDate: Date;
  vehicle?: VehicleInput | null;
}

export interface ScheduleInput {
  requestId: string;
  classes: ScheduleItem[];
  acknowledgement?: WarningAcknowledgement | null;
}

export interface RescheduleInput extends DetailsInput {
  requestId: string;
  reason: string;
  scheduledDate: Date;
  /** Replaces the preselected vehicle; omitted: carried over. */
  vehicle?: VehicleInput | null;
  acknowledgement?: WarningAcknowledgement | null;
}

export interface FeeInput {
  amount: string;
  expectedFinancialSequence: number;
  notes?: string | null;
}

export interface ResultInput {
  result: PracticalTestResult;
  expectedVersion: number;
  actualTestDate?: Date | null;
  /** Required from SCHEDULED: the class was actually examined. */
  confirmExaminationConducted?: boolean;
  /** The vehicle actually used (or explicitly NOT_RECORDED)… */
  vehicle?: VehicleInput | null;
  /** …or confirmation of the preselected one. */
  keepSelectedVehicle?: boolean;
  examinerName?: string | null;
  resultReference?: string | null;
  resultNotes?: string | null;
  reExaminationFee?: FeeInput | null;
}

export interface CorrectionInput {
  expectedVersion: number;
  reason: string;
  status: 'COMPLETED' | 'ABSENT' | 'NOT_CONDUCTED';
  result?: PracticalTestResult | null;
  actualTestDate?: Date | null;
  notConductedReason?: string | null;
  absenceNotes?: string | null;
  vehicle?: VehicleInput | null;
  examinerName?: string | null;
  resultReference?: string | null;
  resultNotes?: string | null;
}

export interface CommandOutcome {
  applicationId: string;
  attemptIds: string[];
  reviewRequired?: boolean;
  financialReviewRequired?: boolean;
}

export interface PracticalTestOverview {
  state: PracticalTestState;
  history: { items: AttemptView[]; total: number };
  applicationStatus: LockedApplication['status'];
}

const has = (actor: AuthenticatedTenantUser, p: TenantPermission) =>
  tenantRoleHasPermissions(actor.role, [p]);

const MAX_BATCH = 10;

/**
 * Official DMT practical tests (Chunk 15): one dated appointment per
 * requested class, scheduled from the application (several classes at once,
 * all or nothing), then attendance, the single optional vehicle and the
 * official result recorded by any authorized staff member (never as the
 * examiner, never limited by instructor qualifications). History is never
 * rewritten: rescheduling cancels and links, corrections keep the old values.
 * Every change holds the application lock and re-derives the class's stage
 * and completion.
 */
@Injectable()
export class PracticalTestsService {
  constructor(
    @Inject(PRACTICAL_TEST_REPOSITORY)
    private readonly tests: PracticalTestRepository,
    @Inject(APPLICATION_FINANCE_REPOSITORY)
    private readonly financeRepo: ApplicationFinanceRepository,
    private readonly access: ApplicationAccess,
    private readonly progress: PracticalTestProgressService,
    private readonly readiness: PracticalTestReadinessService,
    private readonly finances: ApplicationFinancesService,
    private readonly vehicles: VehicleCapabilityService,
    private readonly issuance: LicenceIssuanceService,
    private readonly tx: TransactionManager,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  // -- reads -------------------------------------------------------------------

  async overview(
    actor: AuthenticatedTenantUser,
    applicationId: string,
    page: { page: number; pageSize: number },
  ): Promise<PracticalTestOverview> {
    const application = await this.access.readable(actor, applicationId);
    return {
      state: await this.progress.state(actor.tenantId, applicationId),
      history: await this.tests.views(actor.tenantId, applicationId, page),
      applicationStatus: application.status,
    };
  }

  async readinessAt(
    actor: AuthenticatedTenantUser,
    applicationId: string,
    date: Date,
  ): Promise<ClassTestReadiness[]> {
    const application = await this.access.readable(actor, applicationId);
    return this.readiness.evaluate(
      actor.tenantId,
      {
        id: application.id,
        status: application.status,
        versionId: application.version.id,
        dmtApplicationDate: application.dmtApplicationDate,
      },
      date,
    );
  }

  async attempt(
    actor: AuthenticatedTenantUser,
    attemptId: string,
  ): Promise<AttemptView> {
    const view = await this.tests.view(actor.tenantId, attemptId);
    if (!view) throw attemptNotFound();
    await asAttemptNotFound(this.access.readable(actor, view.applicationId));
    return view;
  }

  // -- appointments ------------------------------------------------------------

  /**
   * Schedules one or more classes of an ACTIVE application, each with its
   * own date and optional details. Separate attempts, created together or
   * not at all; every class's blockers are reported at once.
   */
  async schedule(
    actor: AuthenticatedTenantUser,
    applicationId: string,
    input: ScheduleInput,
    meta: RequestMeta,
  ): Promise<CommandOutcome> {
    const items = input.classes;
    const ids = items.map((i) => i.applicationVehicleClassId);
    if (items.length === 0 || items.length > MAX_BATCH) {
      throw invalid(`Schedule between 1 and ${MAX_BATCH} classes`);
    }
    if (new Set(ids).size !== ids.length) {
      throw invalid('Each class can be scheduled once per request');
    }
    return this.tx.run(async () => {
      const application = await this.access.lockWritable(actor, applicationId);
      const previous = await this.tests.findByRequest(
        actor.tenantId,
        input.requestId,
      );
      if (previous.length > 0) {
        const same =
          previous.every(
            (a) =>
              a.applicationId === application.id &&
              a.rescheduledFromAttemptId === null,
          ) &&
          sameSet(
            previous.map((a) => a.applicationVehicleClassId),
            ids,
          );
        if (!same) throw requestReused();
        return {
          applicationId: application.id,
          attemptIds: previous.map((a) => a.id),
        };
      }
      assertActive(application);
      const today = businessToday(this.clock.now());
      for (const item of items)
        assertAppointmentDate(item.scheduledDate, today);

      const state = await this.progress.state(actor.tenantId, application.id);
      const subject = subjectOf(application);
      const byDate = new Map<string, ClassTestReadiness[]>();
      for (const date of new Set(
        items.map((i) => toIsoDate(i.scheduledDate)),
      )) {
        byDate.set(
          date,
          await this.readiness.evaluate(
            actor.tenantId,
            subject,
            items.find((i) => toIsoDate(i.scheduledDate) === date)!
              .scheduledDate,
            { state },
          ),
        );
      }
      const readiness = items.map((item) => {
        const r = byDate
          .get(toIsoDate(item.scheduledDate))!
          .find(
            (x) =>
              x.applicationVehicleClassId === item.applicationVehicleClassId,
          );
        if (!r) throw classNotFound();
        return r;
      });
      assertNoBlockers(readiness);
      assertAcknowledged(
        'SCHEDULE',
        ids,
        items.map((i) => [
          i.applicationVehicleClassId,
          toIsoDate(i.scheduledDate),
        ]),
        PracticalTestReadinessService.warningsOf(readiness),
        input.acknowledgement,
      );

      const created: string[] = [];
      for (const item of items) {
        const cls = classOf(state, item.applicationVehicleClassId);
        const vehicle = item.vehicle
          ? await this.resolveVehicle(
              actor,
              application,
              cls,
              item.scheduledDate,
              item.vehicle,
            )
          : null;
        const id = await this.tests.create({
          ...detailsOf(item),
          tenantId: actor.tenantId,
          applicationId: application.id,
          applicationVehicleClassId: cls.class.id,
          applicationStageId: cls.stage!.id,
          appointmentNumber: await this.tests.nextNumber(
            actor.tenantId,
            cls.class.id,
          ),
          scheduledDate: item.scheduledDate,
          rescheduledFromAttemptId: null,
          scheduledByTenantUserId: actor.id,
          clientRequestId: input.requestId,
          vehicle,
        });
        created.push(id);
        await this.event(actor, application.id, id, 'SCHEDULED', {
          next: { scheduledDate: toIsoDate(item.scheduledDate) },
        });
        if (vehicle) {
          await this.event(actor, application.id, id, 'VEHICLE_SELECTED', {
            next: vehicleJson(vehicle),
          });
        }
      }
      await this.audit(
        actor,
        application,
        meta,
        TenantAuditAction.PRACTICAL_TEST_SCHEDULED,
        {
          attempts: items.map((item, i) => ({
            attemptId: created[i],
            applicationVehicleClassId: item.applicationVehicleClassId,
            vehicleClassCode: classOf(state, item.applicationVehicleClassId)
              .class.code,
            scheduledDate: toIsoDate(item.scheduledDate),
          })),
        },
      );
      await this.ackAudit(actor, application, meta, readiness, created);
      await this.progress.sync(actor, application, meta);
      return { applicationId: application.id, attemptIds: created };
    });
  }

  /** Cancels a SCHEDULED appointment and records its dated replacement, atomically. */
  async reschedule(
    actor: AuthenticatedTenantUser,
    attemptId: string,
    input: RescheduleInput,
    meta: RequestMeta,
  ): Promise<CommandOutcome> {
    const why = required(input.reason);
    return this.tx.run(async () => {
      const { application, attempt } = await this.lockAttempt(actor, attemptId);
      const previous = await this.tests.findByRequest(
        actor.tenantId,
        input.requestId,
      );
      if (previous.length > 0) {
        if (
          previous.length !== 1 ||
          previous[0]!.rescheduledFromAttemptId !== attempt.id
        ) {
          throw requestReused();
        }
        return { applicationId: application.id, attemptIds: [previous[0]!.id] };
      }
      assertPracticalTestTransition(attempt.status, 'reschedule');
      assertActive(application);
      const today = businessToday(this.clock.now());
      assertAppointmentDate(input.scheduledDate, today);
      const state = await this.progress.state(actor.tenantId, application.id);
      const cls = classOf(state, attempt.applicationVehicleClassId);
      const readiness = (
        await this.readiness.evaluate(
          actor.tenantId,
          subjectOf(application),
          input.scheduledDate,
          { state, replacingAttemptId: attempt.id },
        )
      ).filter((r) => r.applicationVehicleClassId === cls.class.id);
      if (readiness.length === 0) throw classNotFound();
      assertNoBlockers(readiness);
      assertAcknowledged(
        'RESCHEDULE',
        [attempt.id],
        toIsoDate(input.scheduledDate),
        PracticalTestReadinessService.warningsOf(readiness),
        input.acknowledgement,
      );
      const vehicle =
        input.vehicle !== undefined
          ? input.vehicle
            ? await this.resolveVehicle(
                actor,
                application,
                cls,
                input.scheduledDate,
                input.vehicle,
              )
            : null
          : await this.carriedVehicle(
              actor,
              application,
              cls,
              attempt,
              input.scheduledDate,
            );
      await this.change(application, attempt, {
        status: 'CANCELLED',
        cancelledAt: this.clock.now(),
        cancelledByTenantUserId: actor.id,
        cancellationReason: why,
      });
      await this.event(actor, application.id, attempt.id, 'CANCELLED', {
        notes: why,
      });
      const id = await this.tests.create({
        ...mergedDetails(attempt, input),
        tenantId: actor.tenantId,
        applicationId: application.id,
        applicationVehicleClassId: cls.class.id,
        applicationStageId: attempt.applicationStageId,
        appointmentNumber: await this.tests.nextNumber(
          actor.tenantId,
          cls.class.id,
        ),
        scheduledDate: input.scheduledDate,
        rescheduledFromAttemptId: attempt.id,
        scheduledByTenantUserId: actor.id,
        clientRequestId: input.requestId,
        vehicle,
      });
      await this.event(actor, application.id, id, 'RESCHEDULED', {
        previous: {
          attemptId: attempt.id,
          scheduledDate: toIsoDate(attempt.scheduledDate),
        },
        next: { scheduledDate: toIsoDate(input.scheduledDate) },
        notes: why,
      });
      if (vehicle) {
        await this.event(actor, application.id, id, 'VEHICLE_SELECTED', {
          next: vehicleJson(vehicle),
        });
      }
      await this.audit(
        actor,
        application,
        meta,
        TenantAuditAction.PRACTICAL_TEST_RESCHEDULED,
        {
          fromAttemptId: attempt.id,
          toAttemptId: id,
          vehicleClassCode: cls.class.code,
          from: toIsoDate(attempt.scheduledDate),
          to: toIsoDate(input.scheduledDate),
          reason: why,
        },
      );
      await this.ackAudit(actor, application, meta, readiness, [id]);
      await this.progress.sync(actor, application, meta);
      return { applicationId: application.id, attemptIds: [id] };
    });
  }

  /** Records that a SCHEDULED appointment was cancelled (nothing is sent to the DMT). */
  async cancel(
    actor: AuthenticatedTenantUser,
    attemptId: string,
    reason: string,
    meta: RequestMeta,
  ): Promise<CommandOutcome> {
    const why = required(reason);
    return this.tx.run(async () => {
      const { application, attempt } = await this.lockAttempt(actor, attemptId);
      if (attempt.status === 'CANCELLED') return outcome(application, attempt);
      assertPracticalTestTransition(attempt.status, 'cancel');
      await this.change(application, attempt, {
        status: 'CANCELLED',
        cancelledAt: this.clock.now(),
        cancelledByTenantUserId: actor.id,
        cancellationReason: why,
      });
      await this.event(actor, application.id, attempt.id, 'CANCELLED', {
        notes: why,
      });
      await this.audit(
        actor,
        application,
        meta,
        TenantAuditAction.PRACTICAL_TEST_CANCELLED,
        {
          attemptId: attempt.id,
          reason: why,
        },
      );
      await this.progress.sync(actor, application, meta);
      return outcome(application, attempt);
    });
  }

  /** Optional details (reporting time, location, examiner…) until the result. */
  async updateDetails(
    actor: AuthenticatedTenantUser,
    attemptId: string,
    input: DetailsInput & { expectedVersion?: number },
    meta: RequestMeta,
  ): Promise<CommandOutcome> {
    return this.tx.run(async () => {
      const { application, attempt } = await this.lockAttempt(actor, attemptId);
      await this.applyDetails(actor, application, attempt, input, meta);
      return outcome(application, attempt);
    });
  }

  /**
   * The same details for several attempts of the working branch (e.g. one
   * location for the day). All or nothing; applications locked in id order.
   */
  async updateDetailsMany(
    actor: AuthenticatedTenantUser,
    branch: WorkingBranch,
    attemptIds: string[],
    input: DetailsInput,
    meta: RequestMeta,
  ): Promise<{ attemptIds: string[] }> {
    if (new Set(attemptIds).size !== attemptIds.length) {
      throw invalid('Each appointment can be listed once');
    }
    return this.tx.run(async () => {
      // One query at a time: the transaction holds a single connection.
      const found: (AttemptRow | null)[] = [];
      for (const id of attemptIds) {
        found.push(await this.tests.find(actor.tenantId, id));
      }
      if (found.some((a) => !a)) throw attemptNotFound();
      const applicationIds = [
        ...new Set(found.map((a) => a!.applicationId)),
      ].sort();
      const locked = new Map<string, LockedApplication>();
      for (const id of applicationIds) {
        const application = await asAttemptNotFound(
          this.access.lockWritable(actor, id),
        );
        if (application.branchId !== branch.id) throw attemptNotFound();
        locked.set(id, application);
      }
      for (const id of attemptIds) {
        const attempt = (await this.tests.find(actor.tenantId, id))!;
        await this.applyDetails(
          actor,
          locked.get(attempt.applicationId)!,
          attempt,
          input,
          meta,
        );
      }
      return { attemptIds };
    }, LONG_TX);
  }

  /** The one optional vehicle, selectable until the result. */
  async selectVehicle(
    actor: AuthenticatedTenantUser,
    attemptId: string,
    input: { vehicle: VehicleInput; expectedVersion?: number },
    meta: RequestMeta,
  ): Promise<CommandOutcome> {
    return this.tx.run(async () => {
      const { application, attempt } = await this.lockAttempt(actor, attemptId);
      assertOpen(application);
      assertPracticalTestTransition(attempt.status, 'selectVehicle');
      assertVersion(attempt, input.expectedVersion);
      const state = await this.progress.state(actor.tenantId, application.id);
      const cls = classOf(state, attempt.applicationVehicleClassId);
      const vehicle = await this.resolveVehicle(
        actor,
        application,
        cls,
        attempt.scheduledDate,
        input.vehicle,
      );
      if (sameVehicle(attempt, vehicle)) return outcome(application, attempt);
      await this.change(application, attempt, { ...vehicle });
      await this.event(actor, application.id, attempt.id, 'VEHICLE_SELECTED', {
        previous: attempt.vehicleSource ? vehicleJson(attempt) : null,
        next: vehicleJson(vehicle),
      });
      await this.audit(
        actor,
        application,
        meta,
        TenantAuditAction.PRACTICAL_TEST_VEHICLE_SELECTED,
        {
          attemptId: attempt.id,
          from: attempt.vehicleSource ? vehicleJson(attempt) : null,
          to: vehicleJson(vehicle),
        },
      );
      return outcome(application, attempt);
    });
  }

  // -- the trial day -----------------------------------------------------------

  /**
   * Arrival of one applicant for some of their class appointments (one
   * application). Idempotent; never conducts, absents or records results.
   */
  async checkIn(
    actor: AuthenticatedTenantUser,
    attemptIds: string[],
    meta: RequestMeta,
  ): Promise<CommandOutcome> {
    if (
      attemptIds.length === 0 ||
      new Set(attemptIds).size !== attemptIds.length
    ) {
      throw invalid('List each appointment once');
    }
    return this.tx.run(async () => {
      const first = await this.lockAttempt(actor, attemptIds[0]!);
      const application = first.application;
      const today = businessToday(this.clock.now());
      const checked: string[] = [];
      for (const id of attemptIds) {
        const attempt = await this.tests.find(actor.tenantId, id);
        if (!attempt || attempt.applicationId !== application.id) {
          throw new AppError(
            'BAD_REQUEST',
            'PRACTICAL_TEST_CHECK_IN_MIXED',
            'Check in appointments of one applicant at a time',
          );
        }
        if (attempt.attendance === 'PRESENT') continue;
        assertOpen(application);
        assertPracticalTestTransition(attempt.status, 'checkIn');
        assertTrialDayReached(attempt.scheduledDate, today);
        await this.change(application, attempt, {
          attendance: 'PRESENT',
          ...this.arrival(actor),
        });
        await this.event(actor, application.id, attempt.id, 'CHECKED_IN');
        checked.push(attempt.id);
      }
      if (checked.length > 0) {
        await this.audit(
          actor,
          application,
          meta,
          TenantAuditAction.PRACTICAL_TEST_CHECKED_IN,
          {
            attemptIds: checked,
          },
        );
      }
      return { applicationId: application.id, attemptIds };
    });
  }

  /** The applicant didn't come for this class (never automatic). */
  async markAbsent(
    actor: AuthenticatedTenantUser,
    attemptId: string,
    notes: string | null | undefined,
    meta: RequestMeta,
  ): Promise<CommandOutcome> {
    return this.tx.run(async () => {
      const { application, attempt } = await this.lockAttempt(actor, attemptId);
      if (attempt.status === 'ABSENT') return outcome(application, attempt);
      assertOpen(application);
      assertPracticalTestTransition(attempt.status, 'markAbsent');
      assertTrialDayReached(
        attempt.scheduledDate,
        businessToday(this.clock.now()),
      );
      if (attempt.attendance === 'PRESENT') {
        throw new AppError(
          'CONFLICT',
          'PRACTICAL_TEST_APPLICANT_PRESENT',
          'The applicant was checked in: record that the test was not conducted instead',
        );
      }
      await this.change(application, attempt, {
        status: 'ABSENT',
        attendance: 'ABSENT',
        absenceNotes: optional(notes),
        ...this.disposition(actor),
      });
      await this.event(actor, application.id, attempt.id, 'ABSENT', {
        notes: optional(notes),
      });
      await this.audit(
        actor,
        application,
        meta,
        TenantAuditAction.PRACTICAL_TEST_ABSENCE_RECORDED,
        {
          attemptId: attempt.id,
        },
      );
      await this.progress.sync(actor, application, meta);
      return outcome(application, attempt);
    });
  }

  /** The class was examined; the official result follows. */
  async markConducted(
    actor: AuthenticatedTenantUser,
    attemptId: string,
    actualTestDate: Date,
    meta: RequestMeta,
  ): Promise<CommandOutcome> {
    return this.tx.run(async () => {
      const { application, attempt } = await this.lockAttempt(actor, attemptId);
      if (
        attempt.status === 'AWAITING_RESULT' &&
        attempt.actualTestDate?.getTime() === actualTestDate.getTime()
      ) {
        return outcome(application, attempt);
      }
      assertOpen(application);
      assertPracticalTestTransition(attempt.status, 'markConducted');
      const today = businessToday(this.clock.now());
      assertActualTestDate(actualTestDate, attempt.scheduledDate, today);
      const arriving = attempt.attendance !== 'PRESENT';
      await this.change(application, attempt, {
        status: 'AWAITING_RESULT',
        attendance: 'PRESENT',
        ...(arriving ? this.arrival(actor) : {}),
        actualTestDate,
        ...this.disposition(actor),
      });
      if (arriving)
        await this.event(actor, application.id, attempt.id, 'CHECKED_IN');
      await this.event(actor, application.id, attempt.id, 'CONDUCTED', {
        next: { actualTestDate: toIsoDate(actualTestDate) },
      });
      await this.audit(
        actor,
        application,
        meta,
        TenantAuditAction.PRACTICAL_TEST_CONDUCTED,
        {
          attemptId: attempt.id,
          actualTestDate: toIsoDate(actualTestDate),
        },
      );
      await this.progress.sync(actor, application, meta);
      return outcome(application, attempt);
    });
  }

  /** Present, but this class wasn't examined (e.g. postponed by the DMT). */
  async markNotConducted(
    actor: AuthenticatedTenantUser,
    attemptId: string,
    reason: string,
    meta: RequestMeta,
  ): Promise<CommandOutcome> {
    const why = required(reason);
    return this.tx.run(async () => {
      const { application, attempt } = await this.lockAttempt(actor, attemptId);
      if (attempt.status === 'NOT_CONDUCTED')
        return outcome(application, attempt);
      assertOpen(application);
      assertPracticalTestTransition(attempt.status, 'markNotConducted');
      assertTrialDayReached(
        attempt.scheduledDate,
        businessToday(this.clock.now()),
      );
      const arriving = attempt.attendance !== 'PRESENT';
      await this.change(application, attempt, {
        status: 'NOT_CONDUCTED',
        attendance: 'PRESENT',
        ...(arriving ? this.arrival(actor) : {}),
        notConductedReason: why,
        ...this.disposition(actor),
      });
      if (arriving)
        await this.event(actor, application.id, attempt.id, 'CHECKED_IN');
      await this.event(actor, application.id, attempt.id, 'NOT_CONDUCTED', {
        notes: why,
      });
      await this.audit(
        actor,
        application,
        meta,
        TenantAuditAction.PRACTICAL_TEST_NOT_CONDUCTED,
        {
          attemptId: attempt.id,
          reason: why,
        },
      );
      await this.progress.sync(actor, application, meta);
      return outcome(application, attempt);
    });
  }

  /**
   * The official PASSED / FAILED result of one class. From SCHEDULED it also
   * records arrival and examination (explicitly confirmed). The vehicle is
   * confirmed with it. A pass whose evidence doesn't line up (applicant's own
   * vehicle required, readiness not met on the test date, application not
   * active) is kept under review and doesn't count. A failure may carry the
   * agreed re-examination fee in the same transaction.
   */
  async recordResult(
    actor: AuthenticatedTenantUser,
    attemptId: string,
    input: ResultInput,
    meta: RequestMeta,
  ): Promise<CommandOutcome> {
    if (input.result === 'PASSED' && input.reExaminationFee) {
      throw new AppError(
        'BAD_REQUEST',
        'PRACTICAL_TEST_FEE_REQUIRES_FAILURE',
        'A re-examination fee only follows a failed test',
      );
    }
    if (input.reExaminationFee) assertFeePermission(actor);
    if (input.vehicle && input.keepSelectedVehicle) {
      throw invalid('Give the vehicle used or keep the selected one, not both');
    }
    return this.tx.run(async () => {
      const { application, attempt } = await this.lockAttempt(actor, attemptId);
      if (attempt.status === 'COMPLETED') {
        const same =
          attempt.result === input.result &&
          (!input.actualTestDate ||
            attempt.actualTestDate?.getTime() ===
              input.actualTestDate.getTime());
        if (!same) {
          throw new AppError(
            'CONFLICT',
            'PRACTICAL_TEST_RESULT_ALREADY_RECORDED',
            'A result is already recorded for this test: refresh to see it',
            { attemptId: attempt.id, result: attempt.result },
          );
        }
        if (
          input.reExaminationFee &&
          !(await this.financeRepo.practicalFeeRevisionFor(
            actor.tenantId,
            attempt.id,
          ))
        ) {
          throw new AppError(
            'CONFLICT',
            'PRACTICAL_TEST_RESULT_ALREADY_RECORDED',
            'The result is already recorded: add the fee separately',
            { attemptId: attempt.id },
          );
        }
        return {
          ...outcome(application, attempt),
          reviewRequired: attempt.reviewReason !== null,
        };
      }
      assertPracticalTestTransition(attempt.status, 'recordResult');
      assertOpen(application);
      if (attempt.version !== input.expectedVersion) throw stale(attempt);
      const now = this.clock.now();
      const today = businessToday(now);
      const fromScheduled = attempt.status === 'SCHEDULED';
      if (fromScheduled && input.confirmExaminationConducted !== true) {
        throw new AppError(
          'CONFLICT',
          'PRACTICAL_TEST_ATTEMPT_NOT_CONDUCTED',
          'Confirm that the test was actually conducted to record its result',
        );
      }
      const actualTestDate = input.actualTestDate ?? attempt.actualTestDate;
      if (!actualTestDate) {
        throw new AppError(
          'BAD_REQUEST',
          'ACTUAL_TEST_DATE_REQUIRED',
          'Give the date the test actually took place',
        );
      }
      assertActualTestDate(actualTestDate, attempt.scheduledDate, today);
      const state = await this.progress.state(actor.tenantId, application.id);
      const cls = classOf(state, attempt.applicationVehicleClassId);
      const vehicle = await this.confirmedVehicle(
        actor,
        application,
        cls,
        attempt,
        input,
      );
      const review =
        input.result === 'PASSED'
          ? await this.reviewOf(
              application,
              attempt,
              cls,
              actualTestDate,
              vehicle.vehicleSource,
              state,
            )
          : null;
      const arriving = attempt.attendance !== 'PRESENT';
      const examiner =
        input.examinerName !== undefined
          ? optional(input.examinerName)
          : undefined;
      await this.change(application, attempt, {
        status: 'COMPLETED',
        attendance: 'PRESENT',
        ...(arriving ? this.arrival(actor) : {}),
        actualTestDate,
        ...(fromScheduled ? this.disposition(actor) : {}),
        result: input.result,
        resultReference: optional(input.resultReference),
        resultNotes: optional(input.resultNotes),
        resultRecordedAt: now,
        resultRecordedByTenantUserId: actor.id,
        ...vehicle,
        vehicleConfirmedAt: now,
        ...(examiner !== undefined ? { examinerName: examiner } : {}),
        reviewReason: review?.reason ?? null,
        reviewNotes: review?.notes ?? null,
        reviewRaisedAt: review ? now : null,
      });
      if (arriving)
        await this.event(actor, application.id, attempt.id, 'CHECKED_IN');
      if (fromScheduled) {
        await this.event(actor, application.id, attempt.id, 'CONDUCTED', {
          next: { actualTestDate: toIsoDate(actualTestDate) },
        });
      }
      if (!sameVehicle(attempt, vehicle)) {
        await this.event(
          actor,
          application.id,
          attempt.id,
          'VEHICLE_SELECTED',
          {
            previous: attempt.vehicleSource ? vehicleJson(attempt) : null,
            next: vehicleJson(vehicle),
          },
        );
      }
      await this.event(actor, application.id, attempt.id, 'RESULT_RECORDED', {
        next: {
          result: input.result,
          actualTestDate: toIsoDate(actualTestDate),
          vehicle: vehicleJson(vehicle),
          ...(examiner !== undefined ? { examinerName: examiner } : {}),
        },
        notes: optional(input.resultNotes),
      });
      if (review) {
        await this.event(actor, application.id, attempt.id, 'REVIEW_RAISED', {
          next: { reviewReason: review.reason },
          notes: review.notes,
        });
      }
      await this.audit(
        actor,
        application,
        meta,
        input.result === 'PASSED'
          ? TenantAuditAction.PRACTICAL_TEST_PASSED
          : TenantAuditAction.PRACTICAL_TEST_FAILED,
        {
          attemptId: attempt.id,
          vehicleClassCode: cls.class.code,
          appointmentNumber: attempt.appointmentNumber,
          actualTestDate: toIsoDate(actualTestDate),
          vehicle: vehicleJson(vehicle),
          reviewReason: review?.reason ?? null,
          withFee: Boolean(input.reExaminationFee),
        },
      );
      if (input.reExaminationFee) {
        await this.applyFee(
          actor,
          application,
          attempt.id,
          input.reExaminationFee,
          meta,
        );
      }
      await this.progress.sync(actor, application, meta);
      return {
        ...outcome(application, attempt),
        reviewRequired: review !== null,
      };
    });
  }

  /** The agreed re-examination fee for a failed test, recorded later. */
  async reExaminationFee(
    actor: AuthenticatedTenantUser,
    attemptId: string,
    fee: FeeInput,
    meta: RequestMeta,
  ): Promise<CommandOutcome> {
    assertFeePermission(actor);
    return this.tx.run(async () => {
      const { application, attempt } = await this.lockAttempt(actor, attemptId);
      assertOpen(application);
      if (attempt.status !== 'COMPLETED' || attempt.result !== 'FAILED') {
        throw new AppError(
          'CONFLICT',
          'PRACTICAL_TEST_NOT_FAILED',
          'A re-examination fee follows a failed practical test',
        );
      }
      await this.applyFee(actor, application, attempt.id, fee, meta);
      return outcome(application, attempt);
    });
  }

  /**
   * Corrects a recorded outcome (CORRECT; reason required). The old values,
   * the original recorder and the correction actor stay in the history; the
   * class's completion is re-derived. A changed failure with a fee flags the
   * fee for financial review (nothing is reversed).
   */
  async correct(
    actor: AuthenticatedTenantUser,
    attemptId: string,
    input: CorrectionInput,
    meta: RequestMeta,
  ): Promise<CommandOutcome & { financialReviewRequired: boolean }> {
    const why = required(input.reason);
    return this.tx.run(async () => {
      const { application, attempt } = await this.lockAttempt(actor, attemptId);
      assertPracticalTestTransition(attempt.status, 'correct');
      // An issued class's pass is evidence of the recorded endorsement.
      await this.issuance.assertNotIssued(actor.tenantId, application.id, [
        attempt.applicationVehicleClassId,
      ]);
      if (attempt.version !== input.expectedVersion) throw stale(attempt);
      const now = this.clock.now();
      const today = businessToday(now);
      const state = await this.progress.state(actor.tenantId, application.id);
      const cls = classOf(state, attempt.applicationVehicleClassId);
      let change: AttemptChange;
      const arrival = attempt.checkedInAt ? {} : this.arrival(actor);
      const disposition = attempt.outcomeRecordedAt
        ? {}
        : this.disposition(actor);
      if (input.status === 'COMPLETED') {
        const actualTestDate = input.actualTestDate ?? attempt.actualTestDate;
        if (!input.result || !actualTestDate) {
          throw invalid('A completed test needs its result and actual date');
        }
        assertActualTestDate(actualTestDate, attempt.scheduledDate, today);
        const vehicle = input.vehicle
          ? await this.resolveVehicle(
              actor,
              application,
              cls,
              attempt.scheduledDate,
              input.vehicle,
            )
          : attempt.vehicleSource
            ? vehicleFieldsOf(attempt)
            : null;
        if (!vehicle) {
          throw new AppError(
            'BAD_REQUEST',
            'PRACTICAL_TEST_VEHICLE_CONFIRMATION_REQUIRED',
            'Give the vehicle used (or NOT_RECORDED)',
          );
        }
        if (input.result === 'PASSED') {
          const other = cls.progress.unresolved;
          if (other && other.id !== attempt.id) {
            throw new AppError(
              'CONFLICT',
              'PRACTICAL_TEST_UNRESOLVED_ATTEMPT_EXISTS',
              'Another appointment of this class is still open: record its outcome or cancel it first',
              { attemptId: other.id },
            );
          }
        }
        const wasPass =
          attempt.status === 'COMPLETED' && attempt.result === 'PASSED';
        // A pass that only now exists is checked exactly like a recorded
        // one; an existing pass keeps its review state (a resolved review
        // stays resolved) and re-checks only a changed vehicle.
        const review =
          input.result !== 'PASSED'
            ? null
            : !wasPass
              ? await this.reviewOf(
                  application,
                  attempt,
                  cls,
                  actualTestDate,
                  vehicle.vehicleSource,
                  state,
                )
              : correctedReview(
                  attempt,
                  input.vehicle
                    ? await this.restrictionsAt(
                        application,
                        attempt,
                        cls,
                        actualTestDate,
                        state,
                      )
                    : null,
                  vehicle.vehicleSource,
                );
        change = {
          status: 'COMPLETED',
          attendance: 'PRESENT',
          ...arrival,
          ...disposition,
          actualTestDate,
          absenceNotes: null,
          notConductedReason: null,
          result: input.result,
          resultReference:
            input.resultReference !== undefined
              ? optional(input.resultReference)
              : attempt.resultReference,
          resultNotes:
            input.resultNotes !== undefined
              ? optional(input.resultNotes)
              : attempt.resultNotes,
          // The original recorder is kept; the corrector is recorded below.
          ...(attempt.resultRecordedAt
            ? {}
            : {
                resultRecordedAt: now,
                resultRecordedByTenantUserId: actor.id,
              }),
          ...vehicle,
          vehicleConfirmedAt: attempt.vehicleConfirmedAt ?? now,
          ...(input.examinerName !== undefined
            ? { examinerName: optional(input.examinerName) }
            : {}),
          reviewReason: review?.reason ?? null,
          reviewNotes: review?.notes ?? null,
          reviewRaisedAt: review ? (attempt.reviewRaisedAt ?? now) : null,
        };
      } else {
        const notConducted = input.status === 'NOT_CONDUCTED';
        const reason = notConducted
          ? required(input.notConductedReason ?? '')
          : null;
        change = {
          status: input.status,
          attendance: notConducted ? 'PRESENT' : 'ABSENT',
          ...(notConducted
            ? arrival
            : { checkedInAt: null, checkedInByTenantUserId: null }),
          ...disposition,
          actualTestDate: null,
          absenceNotes: notConducted ? null : optional(input.absenceNotes),
          notConductedReason: reason,
          result: null,
          resultReference: null,
          resultNotes: null,
          resultRecordedAt: null,
          resultRecordedByTenantUserId: null,
          reviewReason: null,
          reviewNotes: null,
          reviewRaisedAt: null,
          // The vehicle stays as recorded (it is never confirmed without a result).
          ...(attempt.vehicleConfirmedAt ? { vehicleConfirmedAt: null } : {}),
        };
      }
      const before = outcomeJson(attempt);
      const after = outcomeJson({ ...attempt, ...change } as AttemptRow);
      if (JSON.stringify(before) === JSON.stringify(after)) {
        return {
          ...outcome(application, attempt),
          financialReviewRequired: false,
        };
      }
      await this.change(application, attempt, {
        ...change,
        lastCorrectedAt: now,
        lastCorrectedByTenantUserId: actor.id,
      });
      await this.event(actor, application.id, attempt.id, 'RESULT_CORRECTED', {
        previous: before,
        next: after,
        notes: why,
      });
      const fee = await this.financeRepo.practicalFeeRevisionFor(
        actor.tenantId,
        attempt.id,
      );
      const financialReviewRequired =
        fee !== null &&
        !(input.status === 'COMPLETED' && input.result === 'FAILED');
      await this.audit(
        actor,
        application,
        meta,
        TenantAuditAction.PRACTICAL_TEST_RESULT_CORRECTED,
        {
          attemptId: attempt.id,
          vehicleClassCode: cls.class.code,
          from: { status: attempt.status, result: attempt.result },
          to: { status: change.status, result: change.result ?? null },
          originalRecorderTenantUserId: attempt.resultRecordedByTenantUserId,
          reason: why,
          ...(attempt.result === 'PASSED' && after.result !== 'PASSED'
            ? { downstreamReviewRequired: true }
            : {}),
        },
      );
      if (financialReviewRequired) {
        await this.audit(
          actor,
          application,
          meta,
          TenantAuditAction.PRACTICAL_TEST_FINANCIAL_REVIEW_REQUIRED,
          {
            attemptId: attempt.id,
            feeRevisionId: fee.id,
          },
        );
      }
      await this.progress.sync(actor, application, meta);
      return {
        ...outcome(application, attempt),
        reviewRequired: (change.reviewReason ?? null) !== null,
        financialReviewRequired,
      };
    });
  }

  /** Puts a recorded pass under review: it stops counting until resolved. */
  async raiseReview(
    actor: AuthenticatedTenantUser,
    attemptId: string,
    input: { reason: PracticalTestReviewReason; notes: string },
    meta: RequestMeta,
  ): Promise<CommandOutcome> {
    const notes = required(input.notes);
    return this.tx.run(async () => {
      const { application, attempt } = await this.lockAttempt(actor, attemptId);
      assertPracticalTestTransition(attempt.status, 'review');
      // An issued class's pass is evidence of the recorded endorsement.
      await this.issuance.assertNotIssued(actor.tenantId, application.id, [
        attempt.applicationVehicleClassId,
      ]);
      if (attempt.result !== 'PASSED') {
        throw new AppError(
          'CONFLICT',
          'PRACTICAL_TEST_REVIEW_NOT_APPLICABLE',
          'Only a recorded pass can be put under review',
        );
      }
      if (attempt.reviewReason !== null) {
        throw new AppError(
          'CONFLICT',
          'PRACTICAL_TEST_REVIEW_REQUIRED',
          'This pass is already under review',
          { reviewReason: attempt.reviewReason },
        );
      }
      await this.change(application, attempt, {
        reviewReason: input.reason,
        reviewNotes: notes,
        reviewRaisedAt: this.clock.now(),
      });
      await this.event(actor, application.id, attempt.id, 'REVIEW_RAISED', {
        next: { reviewReason: input.reason },
        notes,
      });
      await this.audit(
        actor,
        application,
        meta,
        TenantAuditAction.PRACTICAL_TEST_REVIEW_RAISED,
        {
          attemptId: attempt.id,
          reviewReason: input.reason,
          notes,
        },
      );
      await this.progress.sync(actor, application, meta);
      return { ...outcome(application, attempt), reviewRequired: true };
    });
  }

  /** Clears a pass's review (after checking the evidence): it counts again. */
  async resolveReview(
    actor: AuthenticatedTenantUser,
    attemptId: string,
    notesInput: string,
    meta: RequestMeta,
  ): Promise<CommandOutcome> {
    const notes = required(notesInput);
    return this.tx.run(async () => {
      const { application, attempt } = await this.lockAttempt(actor, attemptId);
      if (attempt.reviewReason === null) {
        throw new AppError(
          'CONFLICT',
          'PRACTICAL_TEST_NO_OPEN_REVIEW',
          'This test has no open review',
        );
      }
      const state = await this.progress.state(actor.tenantId, application.id);
      const other = classOf(state, attempt.applicationVehicleClassId).progress
        .unresolved;
      if (other && other.id !== attempt.id) {
        throw new AppError(
          'CONFLICT',
          'PRACTICAL_TEST_UNRESOLVED_ATTEMPT_EXISTS',
          'Another appointment of this class is open: cancel it or record its outcome first',
          { attemptId: other.id },
        );
      }
      await this.change(application, attempt, {
        reviewReason: null,
        reviewNotes: null,
        reviewRaisedAt: null,
      });
      await this.event(actor, application.id, attempt.id, 'REVIEW_RESOLVED', {
        previous: {
          reviewReason: attempt.reviewReason,
          reviewNotes: attempt.reviewNotes,
        },
        notes,
      });
      await this.audit(
        actor,
        application,
        meta,
        TenantAuditAction.PRACTICAL_TEST_REVIEW_RESOLVED,
        {
          attemptId: attempt.id,
          reviewReason: attempt.reviewReason,
          notes,
        },
      );
      await this.progress.sync(actor, application, meta);
      return { ...outcome(application, attempt), reviewRequired: false };
    });
  }

  // -- hooks (caller's transaction, application locked) ---------------------

  /** The application closes: planned appointments end; awaited results stay. */
  async onApplicationClosing(
    actor: AuthenticatedTenantUser,
    application: LockedApplication,
    reason: string,
    meta: RequestMeta,
  ): Promise<void> {
    await this.cancelScheduled(actor, application, null, reason, meta);
  }

  /** Classes withdrawn: their planned appointments end; awaited results stay. */
  async onClassesWithdrawn(
    actor: AuthenticatedTenantUser,
    application: LockedApplication,
    applicationVehicleClassIds: string[],
    meta: RequestMeta,
  ): Promise<void> {
    if (applicationVehicleClassIds.length === 0) return;
    await this.cancelScheduled(
      actor,
      application,
      applicationVehicleClassIds,
      'The class was withdrawn from the application',
      meta,
    );
  }

  /** After classes changed: stages and completion brought up to date. */
  async onClassesChanged(
    actor: AuthenticatedTenantUser,
    application: LockedApplication,
    meta: RequestMeta,
  ): Promise<void> {
    await this.progress.sync(actor, application, meta);
  }

  // -- helpers ----------------------------------------------------------------

  private async cancelScheduled(
    actor: AuthenticatedTenantUser,
    application: LockedApplication,
    classIds: string[] | null,
    reason: string,
    meta: RequestMeta,
  ): Promise<void> {
    const scheduled = (
      await this.tests.listFor(actor.tenantId, application.id)
    ).filter(
      (a) =>
        a.status === 'SCHEDULED' &&
        (classIds === null || classIds.includes(a.applicationVehicleClassId)),
    );
    for (const attempt of scheduled) {
      await this.change(application, attempt, {
        status: 'CANCELLED',
        cancelledAt: this.clock.now(),
        cancelledByTenantUserId: actor.id,
        cancellationReason: reason,
      });
      await this.event(actor, application.id, attempt.id, 'CANCELLED', {
        notes: reason,
      });
    }
    if (scheduled.length > 0) {
      await this.audit(
        actor,
        application,
        meta,
        TenantAuditAction.PRACTICAL_TEST_AUTO_CANCELLED,
        {
          attemptIds: scheduled.map((a) => a.id),
          reason,
        },
      );
    }
  }

  private async applyDetails(
    actor: AuthenticatedTenantUser,
    application: LockedApplication,
    attempt: AttemptRow,
    input: DetailsInput & { expectedVersion?: number },
    meta: RequestMeta,
  ): Promise<void> {
    assertOpen(application);
    assertPracticalTestTransition(attempt.status, 'updateDetails');
    assertVersion(attempt, input.expectedVersion);
    const change = changedDetails(attempt, input);
    const keys = Object.keys(change) as (keyof DetailFields)[];
    if (keys.length === 0) return;
    await this.change(application, attempt, change);
    await this.event(actor, application.id, attempt.id, 'DETAILS_UPDATED', {
      previous: Object.fromEntries(keys.map((k) => [k, attempt[k]])),
      next: change,
    });
    await this.audit(
      actor,
      application,
      meta,
      TenantAuditAction.PRACTICAL_TEST_DETAILS_UPDATED,
      {
        attemptId: attempt.id,
        fields: keys,
      },
    );
  }

  /** The vehicle of a result: given, or the preselection explicitly kept. */
  private async confirmedVehicle(
    actor: AuthenticatedTenantUser,
    application: LockedApplication,
    cls: PracticalTestClassState,
    attempt: AttemptRow,
    input: ResultInput,
  ): Promise<Omit<VehicleFields, 'vehicleConfirmedAt'>> {
    if (input.vehicle) {
      return this.resolveVehicle(
        actor,
        application,
        cls,
        attempt.scheduledDate,
        input.vehicle,
      );
    }
    if (input.keepSelectedVehicle && attempt.vehicleSource) {
      return vehicleFieldsOf(attempt);
    }
    throw new AppError(
      'BAD_REQUEST',
      'PRACTICAL_TEST_VEHICLE_CONFIRMATION_REQUIRED',
      attempt.vehicleSource
        ? 'Confirm the selected vehicle or give the one actually used'
        : 'Give the vehicle used (or NOT_RECORDED)',
    );
  }

  private async resolveVehicle(
    actor: AuthenticatedTenantUser,
    application: LockedApplication,
    cls: PracticalTestClassState,
    date: Date,
    input: VehicleInput,
  ): Promise<Omit<VehicleFields, 'vehicleConfirmedAt'>> {
    const notes = optional(input.notes);
    switch (input.source) {
      case 'SCHOOL_MANAGED': {
        if (!input.vehicleId || input.registrationNumber) {
          throw invalid('A school vehicle is chosen by its id only');
        }
        const vehicle = await this.vehicles.assertSelectableForTest(
          actor.tenantId,
          input.vehicleId,
          application.branchId,
          cls.class.vehicleClassId,
          trialDay(date),
        );
        return {
          vehicleSource: 'SCHOOL_MANAGED',
          vehicleId: vehicle.id,
          vehicleRegistration: vehicle.registrationNumber,
          vehicleNotes: notes,
        };
      }
      case 'EXTERNAL':
      case 'CUSTOMER_OWNED': {
        const registration = input.registrationNumber
          ? normaliseRegistration(input.registrationNumber)
          : '';
        if (!registration || input.vehicleId) {
          throw invalid('Give the registration number (no school vehicle id)');
        }
        return {
          vehicleSource: input.source,
          vehicleId: null,
          vehicleRegistration: registration,
          vehicleNotes: notes,
        };
      }
      case 'NOT_RECORDED':
        if (input.vehicleId || input.registrationNumber) {
          throw invalid('An unrecorded vehicle has no id or registration');
        }
        return {
          vehicleSource: 'NOT_RECORDED',
          vehicleId: null,
          vehicleRegistration: null,
          vehicleNotes: notes,
        };
    }
  }

  /** A rescheduled appointment keeps its preselection while still selectable. */
  private async carriedVehicle(
    actor: AuthenticatedTenantUser,
    application: LockedApplication,
    cls: PracticalTestClassState,
    attempt: AttemptRow,
    date: Date,
  ): Promise<Omit<VehicleFields, 'vehicleConfirmedAt'> | null> {
    if (!attempt.vehicleSource) return null;
    if (attempt.vehicleSource === 'SCHOOL_MANAGED') {
      return this.resolveVehicle(actor, application, cls, date, {
        source: 'SCHOOL_MANAGED',
        vehicleId: attempt.vehicleId,
        notes: attempt.vehicleNotes,
      });
    }
    return vehicleFieldsOf(attempt);
  }

  /** The class's medical vehicle restrictions on a date. */
  private async restrictionsAt(
    application: LockedApplication,
    attempt: AttemptRow,
    cls: PracticalTestClassState,
    date: Date,
    state: PracticalTestState,
  ): Promise<readonly MedicalRestrictionType[]> {
    return (
      (
        await this.readiness.evaluate(
          application.tenantId,
          subjectOf(application),
          date,
          { state, replacingAttemptId: attempt.id },
        )
      ).find((r) => r.applicationVehicleClassId === cls.class.id)
        ?.vehicleRestrictions ?? []
    );
  }

  /** Why a new pass doesn't count yet (null: it counts). */
  private async reviewOf(
    application: LockedApplication,
    attempt: AttemptRow,
    cls: PracticalTestClassState,
    actualTestDate: Date,
    source: PracticalTestVehicleSource | null,
    state: PracticalTestState,
  ): Promise<{ reason: PracticalTestReviewReason; notes: string } | null> {
    if (cls.class.status === 'WITHDRAWN') {
      // A leftover appointment of a withdrawn class: never credited silently.
      return {
        reason: 'OTHER',
        notes: 'The class was withdrawn from the application',
      };
    }
    const readiness = (
      await this.readiness.evaluate(
        application.tenantId,
        subjectOf(application),
        actualTestDate,
        { state, replacingAttemptId: attempt.id },
      )
    ).find((r) => r.applicationVehicleClassId === cls.class.id);
    if (vehicleRequirementUnmet(readiness?.vehicleRestrictions ?? [], source)) {
      return VEHICLE_REVIEW;
    }
    if (application.status !== 'ACTIVE') {
      return {
        reason: 'APPLICATION_NOT_ACTIVE',
        notes: `The application was ${application.status} when the result was recorded`,
      };
    }
    const unmet = (readiness?.blockers ?? [])
      .map((b) => b.code)
      .filter((code) => !OWN_BLOCKERS.has(code));
    if (unmet.length > 0) {
      return {
        reason: 'READINESS_NOT_MET',
        notes: `Not met on the test date: ${unmet.join(', ')}`.slice(0, 500),
      };
    }
    return null;
  }

  private async applyFee(
    actor: AuthenticatedTenantUser,
    application: LockedApplication,
    attemptId: string,
    fee: FeeInput,
    meta: RequestMeta,
  ): Promise<void> {
    const amount = parseLkr(fee.amount);
    if (amount <= 0 || amount > MAX_FEE_CENTS) {
      throw new AppError(
        'BAD_REQUEST',
        'INVALID_FEE_AMOUNT',
        'The re-examination fee must be more than zero and at most 1,000,000.00',
      );
    }
    if (
      await this.financeRepo.practicalFeeRevisionFor(actor.tenantId, attemptId)
    ) {
      throw new AppError(
        'CONFLICT',
        'PRACTICAL_TEST_REEXAM_FEE_ALREADY_RECORDED',
        'A re-examination fee is already recorded for this practical test',
      );
    }
    assertFresh(application, fee.expectedFinancialSequence);
    const summary = summarize(
      await this.finances.position(actor.tenantId, application.id),
    );
    assertPriceAgreed(summary);
    const total = summary.agreedPrice! + amount;
    if (total > MAX_TOTAL_CENTS) {
      throw new AppError(
        'BAD_REQUEST',
        'INVALID_FEE_AMOUNT',
        'The new package total would be too large',
      );
    }
    await this.finances.recordPriceChange(
      actor,
      application,
      total,
      'PRACTICAL_TEST_REEXAMINATION_FEE',
      optional(fee.notes) ?? 'Re-examination fee after a failed practical test',
      meta,
      { practicalTestAttemptId: attemptId },
    );
  }

  private async lockAttempt(
    actor: AuthenticatedTenantUser,
    attemptId: string,
  ): Promise<{ application: LockedApplication; attempt: AttemptRow }> {
    const found = await this.tests.find(actor.tenantId, attemptId);
    if (!found) throw attemptNotFound();
    const application = await asAttemptNotFound(
      this.access.lockWritable(actor, found.applicationId),
    );
    const attempt = (await this.tests.find(actor.tenantId, attemptId))!;
    return { application, attempt };
  }

  private async change(
    application: LockedApplication,
    attempt: AttemptRow,
    change: AttemptChange,
  ): Promise<void> {
    const ok = await this.tests.update(
      application.tenantId,
      application.id,
      attempt.id,
      change,
      attempt.version,
    );
    if (!ok) throw stale(attempt);
  }

  private arrival(actor: AuthenticatedTenantUser) {
    return { checkedInAt: this.clock.now(), checkedInByTenantUserId: actor.id };
  }

  private disposition(actor: AuthenticatedTenantUser) {
    return {
      outcomeRecordedAt: this.clock.now(),
      outcomeRecordedByTenantUserId: actor.id,
    };
  }

  private event(
    actor: AuthenticatedTenantUser,
    applicationId: string,
    attemptId: string,
    kind: Parameters<PracticalTestRepository['addEvent']>[0]['kind'],
    extra: {
      previous?: Record<string, unknown> | null;
      next?: Record<string, unknown> | null;
      notes?: string | null;
    } = {},
  ): Promise<void> {
    return this.tests.addEvent({
      tenantId: actor.tenantId,
      applicationId,
      attemptId,
      kind,
      actorTenantUserId: actor.id,
      ...extra,
    });
  }

  private audit(
    actor: AuthenticatedTenantUser,
    application: LockedApplication,
    meta: RequestMeta,
    action: (typeof TenantAuditAction)[keyof typeof TenantAuditAction],
    metadata: Record<string, unknown>,
  ): Promise<void> {
    return this.access.record(
      actor,
      application.branchId,
      application.id,
      meta,
      {
        action,
        metadata,
      },
    );
  }

  private async ackAudit(
    actor: AuthenticatedTenantUser,
    application: LockedApplication,
    meta: RequestMeta,
    readiness: ClassTestReadiness[],
    attemptIds: string[],
  ): Promise<void> {
    const warnings = PracticalTestReadinessService.warningsOf(readiness);
    if (warnings.length === 0) return;
    await this.audit(
      actor,
      application,
      meta,
      TenantAuditAction.PRACTICAL_TEST_WARNINGS_ACKNOWLEDGED,
      {
        attemptIds,
        warnings: warnings.map((w) => ({
          code: w.code,
          vehicleClassCode: w.vehicleClassCode,
        })),
      },
    );
  }
}

/** Blockers reported by this module itself (not evidence on the test date). */
const OWN_BLOCKERS = new Set([
  'PRACTICAL_TEST_UNRESOLVED_ATTEMPT_EXISTS',
  'PRACTICAL_TEST_ALREADY_PASSED',
  'PRACTICAL_TEST_REVIEW_REQUIRED',
  'APPLICATION_NOT_ACTIVE',
  'APPLICATION_CLOSED',
]);

const LONG_TX = { timeoutMs: 30_000 };
/** NUMERIC(12,2): the largest agreed total the ledger stores. */
const MAX_TOTAL_CENTS = 999_999_999_999;
const MAX_FEE_CENTS = 100_000_000;

/**
 * The review a corrected outcome carries (only ever on a pass): a review
 * raised for another reason stays until explicitly resolved; the vehicle
 * requirement is re-checked against the corrected vehicle.
 */
function correctedReview(
  attempt: AttemptRow,
  /** Null: the vehicle didn't change, so its review state stands. */
  restrictions: readonly MedicalRestrictionType[] | null,
  source: PracticalTestVehicleSource | null,
): { reason: PracticalTestReviewReason; notes: string } | null {
  const current = attempt.reviewReason
    ? { reason: attempt.reviewReason, notes: attempt.reviewNotes ?? '' }
    : null;
  if (
    restrictions === null ||
    (current?.reason !== undefined &&
      current.reason !== 'VEHICLE_REQUIREMENT_UNMET')
  ) {
    return current;
  }
  return vehicleRequirementUnmet(restrictions, source) ? VEHICLE_REVIEW : null;
}

const VEHICLE_REVIEW = {
  reason: 'VEHICLE_REQUIREMENT_UNMET' as const,
  notes:
    'The applicant’s own vehicle is required but another (or none) was recorded',
};

function trialDay(date: Date): { startsAt: Date; endsAt: Date } {
  const startsAt = new Date(`${toIsoDate(date)}T00:00:00+05:30`);
  return { startsAt, endsAt: new Date(startsAt.getTime() + 86_400_000) };
}

function subjectOf(application: LockedApplication): ReadinessSubject {
  return {
    id: application.id,
    status: application.status,
    versionId: application.applicationTypeVersionId,
    dmtApplicationDate: application.dmtApplicationDate,
  };
}

function classOf(
  state: PracticalTestState,
  applicationVehicleClassId: string,
): PracticalTestClassState {
  const cls = state.classes.find(
    (c) => c.class.id === applicationVehicleClassId,
  );
  if (!cls) throw classNotFound();
  return cls;
}

function assertNoBlockers(readiness: ClassTestReadiness[]): void {
  const blocked = readiness.filter((r) => r.blockers.length > 0);
  if (blocked.length === 0) return;
  const codes = new Set(blocked.flatMap((r) => r.blockers.map((b) => b.code)));
  const only = codes.size === 1 ? [...codes][0]! : null;
  throw new AppError(
    'CONFLICT',
    only ?? 'PRACTICAL_TEST_SCHEDULING_BLOCKED',
    only
      ? blocked[0]!.blockers[0]!.message
      : 'Some classes cannot be scheduled on the chosen date',
    {
      classes: blocked.map((r) => ({
        applicationVehicleClassId: r.applicationVehicleClassId,
        vehicleClassCode: r.vehicleClassCode,
        evaluatedForDate: toIsoDate(r.evaluatedForDate),
        blockers: r.blockers,
        earliestPracticalTestDate: r.permit?.earliestPracticalTestDate
          ? toIsoDate(r.permit.earliestPracticalTestDate)
          : null,
      })),
    },
  );
}

function detailsOf(input: DetailsInput): DetailFields {
  return {
    reportingTime: input.reportingTime ?? null,
    location: optional(input.location),
    examinerName: optional(input.examinerName),
    examReference: optional(input.examReference),
    appointmentNotes: optional(input.notes),
  };
}

/** A replacement keeps the old details unless given new ones (null clears). */
function mergedDetails(attempt: AttemptRow, input: DetailsInput): DetailFields {
  const current = detailsOfRow(attempt);
  return { ...current, ...changedDetails(current, input) };
}

function detailsOfRow(a: DetailFields): DetailFields {
  return {
    reportingTime: a.reportingTime,
    location: a.location,
    examinerName: a.examinerName,
    examReference: a.examReference,
    appointmentNotes: a.appointmentNotes,
  };
}

function changedDetails(
  current: DetailFields,
  input: DetailsInput,
): Partial<DetailFields> {
  const change: Partial<DetailFields> = {};
  const set = (key: keyof DetailFields, raw: string | null | undefined) => {
    if (raw === undefined) return;
    const value = key === 'reportingTime' ? raw : optional(raw);
    if (value !== current[key]) change[key] = value;
  };
  set('reportingTime', input.reportingTime);
  set('location', input.location);
  set('examinerName', input.examinerName);
  set('examReference', input.examReference);
  set('appointmentNotes', input.notes);
  return change;
}

function vehicleFieldsOf(
  a: VehicleFields,
): Omit<VehicleFields, 'vehicleConfirmedAt'> {
  return {
    vehicleSource: a.vehicleSource,
    vehicleId: a.vehicleId,
    vehicleRegistration: a.vehicleRegistration,
    vehicleNotes: a.vehicleNotes,
  };
}

function sameVehicle(
  a: Omit<VehicleFields, 'vehicleConfirmedAt'>,
  b: Omit<VehicleFields, 'vehicleConfirmedAt'>,
): boolean {
  return (
    a.vehicleSource === b.vehicleSource &&
    a.vehicleId === b.vehicleId &&
    a.vehicleRegistration === b.vehicleRegistration &&
    a.vehicleNotes === b.vehicleNotes
  );
}

function vehicleJson(
  v: Omit<VehicleFields, 'vehicleConfirmedAt'>,
): Record<string, unknown> {
  return {
    source: v.vehicleSource,
    vehicleId: v.vehicleId,
    registrationNumber: v.vehicleRegistration,
  };
}

function outcomeJson(a: AttemptRow): Record<string, unknown> & {
  result: PracticalTestResult | null;
} {
  return {
    status: a.status as PracticalTestAttemptStatus,
    result: a.result,
    actualTestDate: a.actualTestDate ? toIsoDate(a.actualTestDate) : null,
    attendance: a.attendance,
    notConductedReason: a.notConductedReason,
    absenceNotes: a.absenceNotes,
    resultReference: a.resultReference,
    resultNotes: a.resultNotes,
    resultRecordedByTenantUserId: a.resultRecordedByTenantUserId,
    examinerName: a.examinerName,
    vehicle: a.vehicleSource ? vehicleJson(a) : null,
    reviewReason: a.reviewReason,
  };
}

function outcome(
  application: LockedApplication,
  attempt: AttemptRow,
): CommandOutcome {
  return { applicationId: application.id, attemptIds: [attempt.id] };
}

function sameSet(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((x) => b.includes(x));
}

function assertVersion(
  attempt: AttemptRow,
  expected: number | undefined,
): void {
  if (expected !== undefined && attempt.version !== expected)
    throw stale(attempt);
}

/** Official progression needs an ACTIVE application. */
function assertActive(application: LockedApplication): void {
  if (application.status !== 'ACTIVE') {
    throw new AppError(
      'CONFLICT',
      'APPLICATION_NOT_ACTIVE',
      'Practical tests are scheduled for active applications only',
      { status: application.status },
    );
  }
}

/** Trial-day records need an open application (closed: corrections only). */
function assertOpen(application: LockedApplication): void {
  if (!OPEN_STATUSES.includes(application.status)) {
    throw new AppError(
      'CONFLICT',
      'APPLICATION_NOT_OPEN',
      'The application is closed: its practical tests can only be corrected',
      { status: application.status },
    );
  }
}

function assertFeePermission(actor: AuthenticatedTenantUser): void {
  if (
    !has(actor, TenantPermission.APPLICATION_PRICE_REVISE) ||
    !has(actor, TenantPermission.APPLICATION_FINANCE_VIEW)
  ) {
    throw new AppError(
      'FORBIDDEN',
      'TENANT_PERMISSION_DENIED',
      'Adding a re-examination fee needs the price revision permission',
    );
  }
}

function stale(attempt: AttemptRow): AppError {
  return new AppError(
    'CONFLICT',
    'PRACTICAL_TEST_STALE_REVISION',
    'The practical test changed meanwhile: refresh it and try again',
    { version: attempt.version },
  );
}

function optional(value: string | null | undefined): string | null {
  return value?.trim() || null;
}

function required(value: string): string {
  const text = value.trim();
  if (!text)
    throw new AppError('BAD_REQUEST', 'REASON_REQUIRED', 'Give a reason');
  return text;
}

function invalid(message: string): AppError {
  return new AppError('BAD_REQUEST', 'VALIDATION_FAILED', message);
}

function requestReused(): AppError {
  return new AppError(
    'CONFLICT',
    'REQUEST_ID_REUSED',
    'This request id was already used for a different request',
  );
}

function classNotFound(): AppError {
  return new AppError(
    'NOT_FOUND',
    'PRACTICAL_TEST_CLASS_NOT_FOUND',
    'That class is not requested on this application',
  );
}

/** Another branch's/school's attempt: the same answer as an unknown one. */
async function asAttemptNotFound<T>(lookup: Promise<T>): Promise<T> {
  try {
    return await lookup;
  } catch (error) {
    if (error instanceof AppError && error.code === 'APPLICATION_NOT_FOUND') {
      throw attemptNotFound();
    }
    throw error;
  }
}

export function attemptNotFound(): AppError {
  return new AppError(
    'NOT_FOUND',
    'PRACTICAL_TEST_NOT_FOUND',
    'Practical test not found',
  );
}
