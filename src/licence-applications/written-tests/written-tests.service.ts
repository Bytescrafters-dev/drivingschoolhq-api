import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../common/clock/clock.js';
import { AppError } from '../../common/errors/app-error.js';
import type { RequestMeta } from '../../common/http/request-meta.js';
import { businessToday, toIsoDate } from '../../common/time/calendar-date.js';
import type {
  LicenceApplicationStatus,
  WrittenTestAttemptStatus,
  WrittenTestResult,
} from '../../generated/prisma/enums.js';
import { TransactionManager } from '../../prisma/transaction-manager.js';
import { TenantAuditAction } from '../../tenant/audit/common/tenant-audit-action.js';
import type { AuthenticatedTenantUser } from '../../tenant/auth/interfaces/authenticated-tenant-user.js';
import { TenantPermission } from '../../tenant/permissions/tenant-permission.js';
import { tenantRoleHasPermissions } from '../../tenant/permissions/tenant-role-permissions.js';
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
import { TheoryApplicationsService } from '../theory-training/theory-applications.service.js';
import {
  assertAbsenceAllowed,
  assertFutureAppointment,
  assertPastEvent,
  assertScore,
  assertWrittenTestTransition,
  businessTimeNow,
} from './domain/attempt-rules.js';
import {
  type Readiness,
  requiredAcknowledgements,
  warningKey,
} from './domain/readiness.js';
import {
  type AppointmentFields,
  type AttemptChange,
  type AttemptRow,
  type AttemptView,
  WRITTEN_TEST_REPOSITORY,
  type WrittenTestRepository,
} from './interfaces/written-test.repository.js';
import {
  type WrittenTestState,
  WrittenTestProgressService,
} from './written-test-progress.service.js';
import { WrittenTestReadinessService } from './written-test-readiness.service.js';

export interface AppointmentInput {
  scheduledDate: Date;
  scheduledTime?: string | null;
  location?: string | null;
  language?: AppointmentFields['language'];
  method?: AppointmentFields['method'];
  examReference?: string | null;
  notes?: string | null;
}

export interface ReviewInput {
  acknowledgedWarningCodes?: string[];
  expectedReadinessFingerprint?: string;
}

export interface ResultInput {
  actualExamDate?: Date | null;
  result: WrittenTestResult;
  score?: number | null;
  maximumScore?: number | null;
  resultReference?: string | null;
  notes?: string | null;
  reopenTheoryTraining?: { reason: string } | null;
  reExaminationFee?: FeeInput | null;
}

export interface FeeInput {
  amount: string;
  expectedFinancialSequence: number;
  notes?: string | null;
}

export interface CorrectionInput {
  expectedVersion: number;
  reason: string;
  status: 'COMPLETED' | 'ABSENT';
  result?: WrittenTestResult | null;
  actualExamDate?: Date | null;
  score?: number | null;
  maximumScore?: number | null;
  resultReference?: string | null;
  notes?: string | null;
}

export interface HistoricalInput {
  requestId: string;
  reason: string;
  scheduledDate?: Date | null;
  actualExamDate: Date;
  status: 'COMPLETED' | 'ABSENT';
  result?: WrittenTestResult | null;
  score?: number | null;
  maximumScore?: number | null;
  resultReference?: string | null;
  location?: string | null;
  examReference?: string | null;
}

export interface WrittenTestOverview {
  state: WrittenTestState;
  history: { items: AttemptView[]; total: number };
  applicationStatus: LicenceApplicationStatus;
}

export interface CommandOutcome {
  attemptId: string;
  applicationId: string;
  financialReviewRequired?: boolean;
  theoryTraining?: 'REOPENED' | 'ALREADY_INCOMPLETE';
}

const has = (actor: AuthenticatedTenantUser, p: TenantPermission) =>
  tenantRoleHasPermissions(actor.role, [p]);

/**
 * Official DMT written tests of an application (Chunk 12): the school
 * records externally arranged appointments, attendance and the reported
 * result; it never books or grades. One unresolved appointment at a time,
 * history never rewritten (corrections keep the old values), an optional
 * re-examination fee through the package price, and an optional theory
 * reopening. Every change runs under the application lock (the theory lock
 * first when reopening) and re-derives the WRITTEN_TEST stage.
 */
@Injectable()
export class WrittenTestsService {
  constructor(
    @Inject(WRITTEN_TEST_REPOSITORY)
    private readonly tests: WrittenTestRepository,
    @Inject(APPLICATION_FINANCE_REPOSITORY)
    private readonly financeRepo: ApplicationFinanceRepository,
    private readonly access: ApplicationAccess,
    private readonly progress: WrittenTestProgressService,
    private readonly readiness: WrittenTestReadinessService,
    private readonly finances: ApplicationFinancesService,
    private readonly theory: TheoryApplicationsService,
    private readonly tx: TransactionManager,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  // -- reads -------------------------------------------------------------------

  async readinessAt(
    actor: AuthenticatedTenantUser,
    applicationId: string,
    date: Date,
  ): Promise<Readiness> {
    const application = await this.access.readable(actor, applicationId);
    return this.readiness.evaluate(
      actor,
      {
        id: application.id,
        status: application.status,
        versionId: application.version.id,
        dmtApplicationDate: application.dmtApplicationDate,
      },
      date,
    );
  }

  async overview(
    actor: AuthenticatedTenantUser,
    applicationId: string,
    page: { page: number; pageSize: number },
  ): Promise<WrittenTestOverview> {
    const application = await this.access.readable(actor, applicationId);
    return {
      state: await this.progress.state(actor.tenantId, applicationId),
      history: await this.tests.views(actor.tenantId, applicationId, page),
      applicationStatus: application.status,
    };
  }

  async attempt(
    actor: AuthenticatedTenantUser,
    attemptId: string,
  ): Promise<AttemptView> {
    const row = await this.tests.find(actor.tenantId, attemptId);
    if (!row) throw attemptNotFound();
    await asAttemptNotFound(this.access.readable(actor, row.applicationId));
    const view = (
      await this.tests.views(actor.tenantId, row.applicationId, null)
    ).items.find((a) => a.id === attemptId);
    return view!;
  }

  // -- appointments ------------------------------------------------------------

  /** Records an externally arranged DMT appointment (ACTIVE applications). */
  async schedule(
    actor: AuthenticatedTenantUser,
    applicationId: string,
    requestId: string,
    input: AppointmentInput & ReviewInput,
    meta: RequestMeta,
  ): Promise<CommandOutcome> {
    const appointment = appointmentOf(input);
    return this.tx.run(async () => {
      const application = await this.access.lockWritable(actor, applicationId);
      const previous = await this.tests.findByRequest(
        actor.tenantId,
        requestId,
      );
      if (previous) {
        if (
          previous.applicationId !== application.id ||
          previous.rescheduledFromAttemptId ||
          previous.historical
        ) {
          throw requestReused();
        }
        return { attemptId: previous.id, applicationId: application.id };
      }
      const readiness = await this.reviewed(
        actor,
        application,
        appointment,
        input,
        null,
      );
      const id = await this.createAppointment(
        actor,
        application,
        appointment,
        requestId,
        null,
      );
      await this.recordAcknowledgements(actor, application, id, readiness);
      await this.tests.addEvent({
        ...this.eventBase(actor, application.id, id),
        kind: 'SCHEDULED',
      });
      await this.access.record(
        actor,
        application.branchId,
        application.id,
        meta,
        {
          action: TenantAuditAction.WRITTEN_TEST_SCHEDULED,
          metadata: {
            attemptId: id,
            scheduledDate: toIsoDate(appointment.scheduledDate),
          },
        },
      );
      await this.ackAudit(actor, application, id, readiness, meta);
      await this.progress.sync(actor.tenantId, application.id);
      return { attemptId: id, applicationId: application.id };
    });
  }

  /** Cancels a SCHEDULED appointment and records its replacement, atomically. */
  async reschedule(
    actor: AuthenticatedTenantUser,
    attemptId: string,
    requestId: string,
    reason: string,
    input: AppointmentInput & ReviewInput,
    meta: RequestMeta,
  ): Promise<CommandOutcome> {
    const why = required(reason);
    const appointment = appointmentOf(input);
    return this.tx.run(async () => {
      const { application, attempt } = await this.lockAttempt(actor, attemptId);
      const previous = await this.tests.findByRequest(
        actor.tenantId,
        requestId,
      );
      if (previous) {
        if (previous.rescheduledFromAttemptId !== attempt.id)
          throw requestReused();
        return { attemptId: previous.id, applicationId: application.id };
      }
      assertWrittenTestTransition(attempt.status, 'reschedule');
      const readiness = await this.reviewed(
        actor,
        application,
        appointment,
        input,
        attempt.id,
      );
      await this.change(
        actor,
        application,
        attempt,
        {
          status: 'CANCELLED',
          cancelledAt: this.clock.now(),
          cancelledByTenantUserId: actor.id,
          cancellationReason: why,
        },
        attempt.version,
      );
      await this.tests.addEvent({
        ...this.eventBase(actor, application.id, attempt.id),
        kind: 'CANCELLED',
        notes: why,
      });
      const id = await this.createAppointment(
        actor,
        application,
        appointment,
        requestId,
        attempt.id,
      );
      await this.recordAcknowledgements(actor, application, id, readiness);
      await this.tests.addEvent({
        ...this.eventBase(actor, application.id, id),
        kind: 'RESCHEDULED',
        previous: appointmentJson(attempt),
        next: appointmentJson(appointment),
        notes: why,
      });
      await this.access.record(
        actor,
        application.branchId,
        application.id,
        meta,
        {
          action: TenantAuditAction.WRITTEN_TEST_RESCHEDULED,
          metadata: {
            fromAttemptId: attempt.id,
            toAttemptId: id,
            from: toIsoDate(attempt.scheduledDate),
            to: toIsoDate(appointment.scheduledDate),
          },
        },
      );
      await this.ackAudit(actor, application, id, readiness, meta);
      await this.progress.sync(actor.tenantId, application.id);
      return { attemptId: id, applicationId: application.id };
    });
  }

  /**
   * Records that a SCHEDULED appointment was cancelled (the school's
   * knowledge; nothing is sent to the DMT). Allowed on any application.
   */
  async cancel(
    actor: AuthenticatedTenantUser,
    attemptId: string,
    reason: string,
    meta: RequestMeta,
  ): Promise<CommandOutcome> {
    const why = required(reason);
    return this.tx.run(async () => {
      const { application, attempt } = await this.lockAttempt(actor, attemptId);
      assertWrittenTestTransition(attempt.status, 'cancel');
      await this.change(
        actor,
        application,
        attempt,
        {
          status: 'CANCELLED',
          cancelledAt: this.clock.now(),
          cancelledByTenantUserId: actor.id,
          cancellationReason: why,
        },
        attempt.version,
      );
      await this.tests.addEvent({
        ...this.eventBase(actor, application.id, attempt.id),
        kind: 'CANCELLED',
        notes: why,
      });
      await this.access.record(
        actor,
        application.branchId,
        application.id,
        meta,
        {
          action: TenantAuditAction.WRITTEN_TEST_CANCELLED,
          metadata: { attemptId: attempt.id },
        },
      );
      await this.progress.sync(actor.tenantId, application.id);
      return { attemptId: attempt.id, applicationId: application.id };
    });
  }

  /** Fixes a data-entry mistake on a SCHEDULED appointment (no cancellation). */
  async correctAppointment(
    actor: AuthenticatedTenantUser,
    attemptId: string,
    expectedVersion: number,
    reason: string,
    input: Partial<AppointmentInput> & ReviewInput,
    meta: RequestMeta,
  ): Promise<CommandOutcome> {
    const why = required(reason);
    return this.tx.run(async () => {
      const { application, attempt } = await this.lockAttempt(actor, attemptId);
      // Closed applications: only managers' corrections and cancellations.
      assertOpen(application);
      assertWrittenTestTransition(attempt.status, 'correctAppointment');
      const change = changedAppointment(attempt, input);
      if (Object.keys(change).length === 0) {
        return { attemptId: attempt.id, applicationId: application.id };
      }
      let readiness: Readiness | null = null;
      if (
        change.scheduledDate !== undefined ||
        change.scheduledTime !== undefined
      ) {
        // A timing change is reviewed like a schedule (blocks non-ACTIVE).
        readiness = await this.reviewed(
          actor,
          application,
          { ...appointmentFieldsOf(attempt), ...change },
          input,
          attempt.id,
        );
      }
      await this.change(actor, application, attempt, change, expectedVersion);
      if (readiness) {
        await this.recordAcknowledgements(
          actor,
          application,
          attempt.id,
          readiness,
        );
      }
      await this.tests.addEvent({
        ...this.eventBase(actor, application.id, attempt.id),
        kind: 'APPOINTMENT_CORRECTED',
        previous: pick(appointmentJson(attempt), Object.keys(change)),
        next: pick(
          appointmentJson({ ...attempt, ...change }),
          Object.keys(change),
        ),
        notes: why,
      });
      await this.access.record(
        actor,
        application.branchId,
        application.id,
        meta,
        {
          action: TenantAuditAction.WRITTEN_TEST_APPOINTMENT_CORRECTED,
          metadata: { attemptId: attempt.id, fields: Object.keys(change) },
        },
      );
      return { attemptId: attempt.id, applicationId: application.id };
    });
  }

  // -- attendance and results -------------------------------------------------

  /** ATTENDED (awaiting the result) or ABSENT, from SCHEDULED. */
  async recordAttendance(
    actor: AuthenticatedTenantUser,
    attemptId: string,
    input:
      | { status: 'ATTENDED'; actualExamDate: Date }
      | { status: 'ABSENT'; notes?: string | null },
    meta: RequestMeta,
  ): Promise<CommandOutcome> {
    return this.tx.run(async () => {
      const { application, attempt } = await this.lockAttempt(actor, attemptId);
      assertOpen(application);
      const target: WrittenTestAttemptStatus =
        input.status === 'ATTENDED' ? 'AWAITING_RESULT' : 'ABSENT';
      // A retry of what's already recorded changes nothing.
      if (
        attempt.status === target &&
        (input.status === 'ABSENT' ||
          attempt.actualExamDate?.getTime() === input.actualExamDate.getTime())
      ) {
        return { attemptId: attempt.id, applicationId: application.id };
      }
      assertWrittenTestTransition(attempt.status, 'recordAttendance');
      const now = this.clock.now();
      const today = businessToday(now);
      if (input.status === 'ATTENDED') {
        assertPastEvent(input.actualExamDate, today);
        assertNotBeforeAppointment(input.actualExamDate, attempt.scheduledDate);
      } else {
        assertAbsenceAllowed(
          attempt.scheduledDate,
          attempt.scheduledTime,
          today,
          businessTimeNow(now),
        );
      }
      await this.change(
        actor,
        application,
        attempt,
        {
          status: target,
          actualExamDate:
            input.status === 'ATTENDED' ? input.actualExamDate : null,
          attendanceRecordedAt: now,
          attendanceRecordedByTenantUserId: actor.id,
          absenceNotes:
            input.status === 'ABSENT' ? optional(input.notes) : null,
        },
        attempt.version,
      );
      await this.tests.addEvent({
        ...this.eventBase(actor, application.id, attempt.id),
        kind: input.status === 'ATTENDED' ? 'ATTENDED' : 'ABSENT',
        notes: input.status === 'ABSENT' ? optional(input.notes) : null,
      });
      await this.access.record(
        actor,
        application.branchId,
        application.id,
        meta,
        {
          action:
            input.status === 'ATTENDED'
              ? TenantAuditAction.WRITTEN_TEST_ATTENDANCE_RECORDED
              : TenantAuditAction.WRITTEN_TEST_ABSENCE_RECORDED,
          metadata: { attemptId: attempt.id },
        },
      );
      await this.progress.sync(actor.tenantId, application.id);
      return { attemptId: attempt.id, applicationId: application.id };
    });
  }

  /**
   * The official PASSED/FAILED result (from SCHEDULED it records attendance
   * too). For a failure, optionally in the same transaction: a
   * re-examination fee and/or reopening theory training.
   */
  async recordResult(
    actor: AuthenticatedTenantUser,
    attemptId: string,
    input: ResultInput,
    meta: RequestMeta,
  ): Promise<CommandOutcome> {
    if (
      input.result === 'PASSED' &&
      (input.reExaminationFee || input.reopenTheoryTraining)
    ) {
      throw new AppError(
        'BAD_REQUEST',
        'WRITTEN_TEST_OPTION_REQUIRES_FAILURE',
        'A re-examination fee or more theory training only follow a failed exam',
      );
    }
    if (input.reExaminationFee) this.assertFeePermission(actor);
    if (input.reopenTheoryTraining) {
      if (!has(actor, TenantPermission.THEORY_TRAINING_CORRECT)) {
        throw denied(
          'Reopening theory training needs the training correction permission',
        );
      }
      required(input.reopenTheoryTraining.reason);
    }
    assertScore(input.score ?? null, input.maximumScore ?? null);
    return this.tx.run(async () => {
      // Theory lock before any application lock (the Chunk 11 order).
      if (input.reopenTheoryTraining)
        await this.theory.lockScheduling(actor.tenantId);
      const { application, attempt } = await this.lockAttempt(actor, attemptId);
      assertOpen(application);
      if (
        attempt.status === 'COMPLETED' &&
        attempt.result === input.result &&
        (!input.actualExamDate ||
          attempt.actualExamDate?.getTime() === input.actualExamDate.getTime())
      ) {
        // A retry; options selected now that weren't applied then are not
        // silently dropped.
        const feeMissing =
          input.reExaminationFee &&
          !(await this.financeRepo.feeRevisionFor(actor.tenantId, attempt.id));
        const reopenMissing =
          input.reopenTheoryTraining &&
          !(await this.theory.reopenedSince(
            actor.tenantId,
            application.id,
            attempt.resultRecordedAt!,
          ));
        if (feeMissing || reopenMissing) {
          throw new AppError(
            'CONFLICT',
            'WRITTEN_TEST_RESULT_ALREADY_RECORDED',
            'The result is already recorded: add the fee or reopen training separately',
            { attemptId: attempt.id },
          );
        }
        return { attemptId: attempt.id, applicationId: application.id };
      }
      assertWrittenTestTransition(attempt.status, 'recordResult');
      const now = this.clock.now();
      const combined = attempt.status === 'SCHEDULED';
      const actualExamDate = input.actualExamDate ?? attempt.actualExamDate;
      if (!actualExamDate) {
        throw new AppError(
          'BAD_REQUEST',
          'ACTUAL_EXAM_DATE_REQUIRED',
          'Give the date the exam actually took place',
        );
      }
      assertPastEvent(actualExamDate, businessToday(now));
      assertNotBeforeAppointment(actualExamDate, attempt.scheduledDate);
      await this.change(
        actor,
        application,
        attempt,
        {
          status: 'COMPLETED',
          actualExamDate,
          ...(combined
            ? {
                attendanceRecordedAt: now,
                attendanceRecordedByTenantUserId: actor.id,
              }
            : {}),
          result: input.result,
          score: input.score ?? null,
          maximumScore: input.maximumScore ?? null,
          resultReference: optional(input.resultReference),
          resultNotes: optional(input.notes),
          resultRecordedAt: now,
          resultRecordedByTenantUserId: actor.id,
        },
        attempt.version,
      );
      if (combined) {
        await this.tests.addEvent({
          ...this.eventBase(actor, application.id, attempt.id),
          kind: 'ATTENDED',
        });
      }
      await this.tests.addEvent({
        ...this.eventBase(actor, application.id, attempt.id),
        kind: 'RESULT_RECORDED',
        next: {
          result: input.result,
          actualExamDate: toIsoDate(actualExamDate),
        },
        notes: optional(input.notes),
      });
      await this.access.record(
        actor,
        application.branchId,
        application.id,
        meta,
        {
          action:
            input.result === 'PASSED'
              ? TenantAuditAction.WRITTEN_TEST_PASSED
              : TenantAuditAction.WRITTEN_TEST_FAILED,
          metadata: {
            attemptId: attempt.id,
            appointmentNumber: attempt.appointmentNumber,
            actualExamDate: toIsoDate(actualExamDate),
            withFee: Boolean(input.reExaminationFee),
            reopenTheory: Boolean(input.reopenTheoryTraining),
          },
        },
      );
      const outcome: CommandOutcome = {
        attemptId: attempt.id,
        applicationId: application.id,
      };
      if (input.reExaminationFee) {
        await this.applyFee(
          actor,
          application,
          attempt.id,
          input.reExaminationFee,
          meta,
        );
      }
      if (input.reopenTheoryTraining) {
        const reopened = await this.theory.reopenLocked(
          actor,
          application,
          required(input.reopenTheoryTraining.reason),
          meta,
        );
        outcome.theoryTraining =
          reopened === 'REOPENED' ? 'REOPENED' : 'ALREADY_INCOMPLETE';
      }
      await this.progress.sync(actor.tenantId, application.id);
      return outcome;
    });
  }

  /** The agreed re-examination fee for a failed exam, recorded later. */
  async reExaminationFee(
    actor: AuthenticatedTenantUser,
    attemptId: string,
    fee: FeeInput,
    meta: RequestMeta,
  ): Promise<CommandOutcome> {
    this.assertFeePermission(actor);
    return this.tx.run(async () => {
      const { application, attempt } = await this.lockAttempt(actor, attemptId);
      assertOpen(application);
      if (attempt.status !== 'COMPLETED' || attempt.result !== 'FAILED') {
        throw new AppError(
          'CONFLICT',
          'WRITTEN_TEST_NOT_FAILED',
          'A re-examination fee follows a failed exam',
        );
      }
      await this.applyFee(actor, application, attempt.id, fee, meta);
      return { attemptId: attempt.id, applicationId: application.id };
    });
  }

  /**
   * Corrects a recorded outcome (managers; reason required). The old values
   * stay in the history; the stage is re-derived. A failed → passed change
   * with a fee flags the fee for financial review (nothing is reversed).
   */
  async correctResult(
    actor: AuthenticatedTenantUser,
    attemptId: string,
    input: CorrectionInput,
    meta: RequestMeta,
  ): Promise<CommandOutcome> {
    const why = required(input.reason);
    assertScore(input.score ?? null, input.maximumScore ?? null);
    return this.tx.run(async () => {
      const { application, attempt } = await this.lockAttempt(actor, attemptId);
      assertWrittenTestTransition(attempt.status, 'correctResult');
      const now = this.clock.now();
      let change: AttemptChange;
      if (input.status === 'COMPLETED') {
        const actualExamDate = input.actualExamDate ?? attempt.actualExamDate;
        if (!input.result || !actualExamDate) {
          throw new AppError(
            'BAD_REQUEST',
            'VALIDATION_FAILED',
            'A completed exam needs its result and actual date',
          );
        }
        assertPastEvent(actualExamDate, businessToday(now));
        change = {
          status: 'COMPLETED',
          actualExamDate,
          ...(attempt.attendanceRecordedAt
            ? {}
            : {
                attendanceRecordedAt: now,
                attendanceRecordedByTenantUserId: actor.id,
              }),
          absenceNotes: null,
          result: input.result,
          score: input.score ?? null,
          maximumScore: input.maximumScore ?? null,
          resultReference: optional(input.resultReference),
          resultNotes: optional(input.notes),
          resultRecordedAt: now,
          resultRecordedByTenantUserId: actor.id,
        };
      } else {
        change = {
          status: 'ABSENT',
          actualExamDate: null,
          ...(attempt.attendanceRecordedAt
            ? {}
            : {
                attendanceRecordedAt: now,
                attendanceRecordedByTenantUserId: actor.id,
              }),
          absenceNotes: optional(input.notes),
          result: null,
          score: null,
          maximumScore: null,
          resultReference: null,
          resultNotes: null,
          resultRecordedAt: null,
          resultRecordedByTenantUserId: null,
        };
      }
      // A pass must not sit next to another open appointment.
      if (input.status === 'COMPLETED' && input.result === 'PASSED') {
        const state = await this.progress.state(actor.tenantId, application.id);
        const other = state.progress.unresolved;
        if (other && other.id !== attempt.id) {
          throw new AppError(
            'CONFLICT',
            'EXAM_RESULT_REQUIRES_REVIEW',
            'Another appointment is still open: record its outcome or cancel it first',
            { attemptId: other.id },
          );
        }
      }
      const before = outcomeJson(attempt);
      const after = outcomeJson({ ...attempt, ...change } as AttemptRow);
      // Nothing actually changes: no event, no version bump.
      if (
        attempt.version === input.expectedVersion &&
        JSON.stringify(before) === JSON.stringify(after)
      ) {
        return {
          attemptId: attempt.id,
          applicationId: application.id,
          financialReviewRequired: false,
        };
      }
      await this.change(
        actor,
        application,
        attempt,
        change,
        input.expectedVersion,
      );
      await this.tests.addEvent({
        ...this.eventBase(actor, application.id, attempt.id),
        kind: 'RESULT_CORRECTED',
        previous: before,
        next: after,
        notes: why,
      });
      const fee = await this.financeRepo.feeRevisionFor(
        actor.tenantId,
        attempt.id,
      );
      const financialReviewRequired =
        fee !== null &&
        !(input.status === 'COMPLETED' && input.result === 'FAILED');
      const lostPass = attempt.result === 'PASSED' && after.result !== 'PASSED';
      await this.access.record(
        actor,
        application.branchId,
        application.id,
        meta,
        {
          action: TenantAuditAction.WRITTEN_TEST_RESULT_CORRECTED,
          metadata: {
            attemptId: attempt.id,
            from: { status: attempt.status, result: attempt.result },
            to: { status: change.status, result: change.result ?? null },
            ...(lostPass ? { downstreamReviewRequired: true } : {}),
          },
        },
      );
      if (financialReviewRequired) {
        await this.access.record(
          actor,
          application.branchId,
          application.id,
          meta,
          {
            action: TenantAuditAction.WRITTEN_TEST_FINANCIAL_REVIEW_REQUIRED,
            metadata: { attemptId: attempt.id, feeRevisionId: fee.id },
          },
        );
      }
      // Closed cases keep their stage as finalized; the audit flags review.
      if (OPEN_STATUSES.includes(application.status)) {
        await this.progress.sync(actor.tenantId, application.id);
      }
      return {
        attemptId: attempt.id,
        applicationId: application.id,
        financialReviewRequired,
      };
    });
  }

  /**
   * An exam that took place but was never scheduled here (managers; reason
   * required). Open applications only; never a future appointment.
   */
  async recordHistorical(
    actor: AuthenticatedTenantUser,
    applicationId: string,
    input: HistoricalInput,
    meta: RequestMeta,
  ): Promise<CommandOutcome> {
    const why = required(input.reason);
    assertScore(input.score ?? null, input.maximumScore ?? null);
    return this.tx.run(async () => {
      const application = await this.access.lockWritable(actor, applicationId);
      const previous = await this.tests.findByRequest(
        actor.tenantId,
        input.requestId,
      );
      if (previous) {
        if (previous.applicationId !== application.id || !previous.historical)
          throw requestReused();
        return { attemptId: previous.id, applicationId: application.id };
      }
      assertOpen(application);
      const state = await this.progress.state(actor.tenantId, application.id);
      if (
        state.applicability !== 'REQUIRED' &&
        state.applicability !== 'OPTIONAL'
      ) {
        throw new AppError(
          'CONFLICT',
          state.applicability === 'CONDITIONAL'
            ? 'WRITTEN_TEST_REQUIREMENT_UNRESOLVED'
            : 'WRITTEN_TEST_NOT_APPLICABLE',
          'The written test must apply to record its result',
        );
      }
      if (state.progress.unresolved) {
        throw new AppError(
          'CONFLICT',
          'UNRESOLVED_WRITTEN_TEST_EXISTS',
          'Resolve the current appointment first',
        );
      }
      const now = this.clock.now();
      const today = businessToday(now);
      assertPastEvent(input.actualExamDate, today);
      if (input.status === 'COMPLETED' && !input.result) {
        throw new AppError(
          'BAD_REQUEST',
          'VALIDATION_FAILED',
          'Give the result',
        );
      }
      const scheduledDate = input.scheduledDate ?? input.actualExamDate;
      assertPastEvent(scheduledDate, today);
      assertNotBeforeAppointment(input.actualExamDate, scheduledDate);
      const completed = input.status === 'COMPLETED';
      const id = await this.tests.create({
        tenantId: actor.tenantId,
        applicationId: application.id,
        applicationStageId: state.stage!.id,
        appointmentNumber: await this.tests.nextNumber(
          actor.tenantId,
          application.id,
        ),
        scheduledDate,
        scheduledTime: null,
        location: optional(input.location),
        language: null,
        method: null,
        examReference: optional(input.examReference),
        appointmentNotes: null,
        status: input.status,
        rescheduledFromAttemptId: null,
        historical: true,
        scheduledByTenantUserId: actor.id,
        clientRequestId: input.requestId,
        outcome: {
          actualExamDate: completed ? input.actualExamDate : null,
          attendanceRecordedAt: now,
          attendanceRecordedByTenantUserId: actor.id,
          ...(completed
            ? {
                result: input.result!,
                score: input.score ?? null,
                maximumScore: input.maximumScore ?? null,
                resultReference: optional(input.resultReference),
                resultRecordedAt: now,
                resultRecordedByTenantUserId: actor.id,
              }
            : {}),
        },
      });
      await this.tests.addEvent({
        ...this.eventBase(actor, application.id, id),
        kind: 'HISTORICAL_RECORDED',
        next: {
          status: input.status,
          result: input.result ?? null,
          actualExamDate: toIsoDate(input.actualExamDate),
        },
        notes: why,
      });
      await this.access.record(
        actor,
        application.branchId,
        application.id,
        meta,
        {
          action: TenantAuditAction.WRITTEN_TEST_HISTORICAL_RESULT_RECORDED,
          metadata: {
            attemptId: id,
            status: input.status,
            result: input.result ?? null,
          },
        },
      );
      await this.progress.sync(actor.tenantId, application.id);
      return { attemptId: id, applicationId: application.id };
    });
  }

  // -- application lifecycle hooks -------------------------------------------

  /**
   * The application is being cancelled / abandoned (caller's transaction,
   * application locked): planned appointments end with it. An exam already
   * sat (AWAITING_RESULT) stays so its official result can still be
   * recorded; history is kept.
   */
  async onApplicationClosing(
    actor: AuthenticatedTenantUser,
    application: LockedApplication,
    reason: string,
    meta: RequestMeta,
  ): Promise<void> {
    const scheduled = (
      await this.tests.listFor(actor.tenantId, application.id)
    ).filter((a) => a.status === 'SCHEDULED');
    for (const attempt of scheduled) {
      await this.change(
        actor,
        application,
        attempt,
        {
          status: 'CANCELLED',
          cancelledAt: this.clock.now(),
          cancelledByTenantUserId: actor.id,
          cancellationReason: reason,
        },
        attempt.version,
      );
      await this.tests.addEvent({
        ...this.eventBase(actor, application.id, attempt.id),
        kind: 'CANCELLED',
        notes: reason,
      });
      await this.access.record(
        actor,
        application.branchId,
        application.id,
        meta,
        {
          action: TenantAuditAction.WRITTEN_TEST_AUTO_CANCELLED,
          metadata: { attemptId: attempt.id, reason },
        },
      );
    }
    if (scheduled.length > 0) {
      await this.progress.sync(actor.tenantId, application.id);
    }
  }

  // -- helpers ----------------------------------------------------------------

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

  /** Recomputed readiness must have no blockers and be acknowledged as seen. */
  private async reviewed(
    actor: AuthenticatedTenantUser,
    application: LockedApplication,
    appointment: AppointmentFields,
    review: ReviewInput,
    replacing: string | null,
  ): Promise<Readiness> {
    const now = this.clock.now();
    assertFutureAppointment(
      appointment.scheduledDate,
      appointment.scheduledTime,
      businessToday(now),
      businessTimeNow(now),
    );
    const readiness = await this.readiness.evaluate(
      actor,
      {
        id: application.id,
        status: application.status,
        versionId: application.applicationTypeVersionId,
        dmtApplicationDate: application.dmtApplicationDate,
      },
      appointment.scheduledDate,
      replacing,
    );
    const blocker = readiness.blockers[0];
    if (blocker) {
      throw new AppError('CONFLICT', blocker.code, blocker.message, {
        readiness,
      });
    }
    const needed = requiredAcknowledgements(readiness);
    const given = new Set(review.acknowledgedWarningCodes ?? []);
    if (needed.some((key) => !given.has(key))) {
      throw new AppError(
        'CONFLICT',
        'EXAM_READINESS_ACKNOWLEDGEMENT_REQUIRED',
        'Review and acknowledge the readiness warnings',
        { readiness, missing: needed.filter((k) => !given.has(k)) },
      );
    }
    if (
      needed.length > 0 &&
      review.expectedReadinessFingerprint !== readiness.fingerprint
    ) {
      throw new AppError(
        'CONFLICT',
        'EXAM_READINESS_CHANGED',
        'The readiness changed since it was reviewed: review it again',
        { readiness },
      );
    }
    return readiness;
  }

  private async createAppointment(
    actor: AuthenticatedTenantUser,
    application: LockedApplication,
    appointment: AppointmentFields,
    requestId: string,
    rescheduledFrom: string | null,
  ): Promise<string> {
    const state = await this.progress.state(actor.tenantId, application.id);
    return this.tests.create({
      ...appointment,
      tenantId: actor.tenantId,
      applicationId: application.id,
      applicationStageId: state.stage!.id,
      appointmentNumber: await this.tests.nextNumber(
        actor.tenantId,
        application.id,
      ),
      status: 'SCHEDULED',
      rescheduledFromAttemptId: rescheduledFrom,
      historical: false,
      scheduledByTenantUserId: actor.id,
      clientRequestId: requestId,
    });
  }

  private async recordAcknowledgements(
    actor: AuthenticatedTenantUser,
    application: LockedApplication,
    attemptId: string,
    readiness: Readiness,
  ): Promise<void> {
    await this.tests.addAcknowledgements(
      readiness.warnings
        .filter((w) => w.acknowledgementRequired)
        .map((w) => ({
          tenantId: actor.tenantId,
          applicationId: application.id,
          attemptId,
          warningCode: warningKey(w),
          fingerprint: readiness.fingerprint,
          details: w.details,
          actorTenantUserId: actor.id,
        })),
    );
  }

  private async ackAudit(
    actor: AuthenticatedTenantUser,
    application: LockedApplication,
    attemptId: string,
    readiness: Readiness,
    meta: RequestMeta,
  ): Promise<void> {
    const acknowledged = requiredAcknowledgements(readiness);
    if (acknowledged.length === 0) return;
    await this.access.record(
      actor,
      application.branchId,
      application.id,
      meta,
      {
        action: TenantAuditAction.WRITTEN_TEST_READINESS_ACKNOWLEDGED,
        metadata: { attemptId, warnings: acknowledged },
      },
    );
  }

  private async applyFee(
    actor: AuthenticatedTenantUser,
    application: LockedApplication,
    attemptId: string,
    fee: FeeInput,
    meta: RequestMeta,
  ): Promise<void> {
    const amount = parseLkr(fee.amount);
    if (amount <= 0) {
      throw new AppError(
        'BAD_REQUEST',
        'INVALID_FEE_AMOUNT',
        'The re-examination fee must be more than zero',
      );
    }
    if (amount > MAX_FEE_CENTS) {
      throw new AppError(
        'BAD_REQUEST',
        'INVALID_FEE_AMOUNT',
        'The re-examination fee is too large',
      );
    }
    if (await this.financeRepo.feeRevisionFor(actor.tenantId, attemptId)) {
      throw new AppError(
        'CONFLICT',
        'WRITTEN_TEST_FEE_ALREADY_RECORDED',
        'A re-examination fee is already recorded for this exam',
      );
    }
    assertFresh(application, fee.expectedFinancialSequence);
    const summary = summarize(
      await this.finances.position(actor.tenantId, application.id),
    );
    assertPriceAgreed(summary);
    await this.finances.recordPriceChange(
      actor,
      application,
      checkedTotal(summary.agreedPrice! + amount),
      'WRITTEN_TEST_REEXAMINATION_FEE',
      optional(fee.notes) ?? 'Re-examination fee after a failed written test',
      meta,
      { writtenTestAttemptId: attemptId },
    );
  }

  private assertFeePermission(actor: AuthenticatedTenantUser): void {
    if (
      !has(actor, TenantPermission.APPLICATION_PRICE_REVISE) ||
      !has(actor, TenantPermission.APPLICATION_FINANCE_VIEW)
    ) {
      throw denied(
        'Adding a re-examination fee needs the price revision permission',
      );
    }
  }

  private async change(
    actor: AuthenticatedTenantUser,
    application: LockedApplication,
    attempt: AttemptRow,
    change: AttemptChange,
    expectedVersion: number,
  ): Promise<void> {
    const ok = await this.tests.update(
      actor.tenantId,
      application.id,
      attempt.id,
      change,
      expectedVersion,
    );
    if (!ok) {
      throw new AppError(
        'CONFLICT',
        'CONCURRENT_MODIFICATION',
        'The appointment changed meanwhile: reload it',
        { version: attempt.version },
      );
    }
  }

  private eventBase(
    actor: AuthenticatedTenantUser,
    applicationId: string,
    attemptId: string,
  ) {
    return {
      tenantId: actor.tenantId,
      applicationId,
      attemptId,
      actorTenantUserId: actor.id,
    };
  }
}

function appointmentOf(input: AppointmentInput): AppointmentFields {
  return {
    scheduledDate: input.scheduledDate,
    scheduledTime: input.scheduledTime ?? null,
    location: optional(input.location),
    language: input.language ?? null,
    method: input.method ?? null,
    examReference: optional(input.examReference),
    appointmentNotes: optional(input.notes),
  };
}

function changedAppointment(
  attempt: AttemptRow,
  input: Partial<AppointmentInput>,
): Partial<AppointmentFields> {
  const change: Partial<AppointmentFields> = {};
  if (
    input.scheduledDate &&
    input.scheduledDate.getTime() !== attempt.scheduledDate.getTime()
  ) {
    change.scheduledDate = input.scheduledDate;
  }
  if (
    input.scheduledTime !== undefined &&
    input.scheduledTime !== attempt.scheduledTime
  ) {
    change.scheduledTime = input.scheduledTime;
  }
  for (const key of ['location', 'examReference'] as const) {
    if (input[key] === undefined) continue;
    const value = optional(input[key]);
    if (value !== attempt[key]) change[key] = value;
  }
  if (
    input.notes !== undefined &&
    optional(input.notes) !== attempt.appointmentNotes
  ) {
    change.appointmentNotes = optional(input.notes);
  }
  if (input.language !== undefined && input.language !== attempt.language) {
    change.language = input.language;
  }
  if (input.method !== undefined && input.method !== attempt.method) {
    change.method = input.method;
  }
  return change;
}

/** NUMERIC(12,2): the largest agreed total the ledger stores. */
const MAX_TOTAL_CENTS = 999_999_999_999;
const MAX_FEE_CENTS = 100_000_000;

function checkedTotal(total: number): number {
  if (total > MAX_TOTAL_CENTS) {
    throw new AppError(
      'BAD_REQUEST',
      'INVALID_FEE_AMOUNT',
      'The new package total would be too large',
    );
  }
  return total;
}

/** An exam can't have happened before its appointment date. */
function assertNotBeforeAppointment(actual: Date, scheduled: Date): void {
  if (actual < scheduled) {
    throw new AppError(
      'BAD_REQUEST',
      'EXAM_DATE_BEFORE_APPOINTMENT',
      'The exam date is before the appointment date (correct the appointment first)',
    );
  }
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

function appointmentFieldsOf(a: AppointmentFields): AppointmentFields {
  return {
    scheduledDate: a.scheduledDate,
    scheduledTime: a.scheduledTime,
    location: a.location,
    language: a.language,
    method: a.method,
    examReference: a.examReference,
    appointmentNotes: a.appointmentNotes,
  };
}

function appointmentJson(a: AppointmentFields): Record<string, unknown> {
  return {
    scheduledDate: toIsoDate(a.scheduledDate),
    scheduledTime: a.scheduledTime,
    location: a.location,
    language: a.language,
    method: a.method,
    examReference: a.examReference,
    appointmentNotes: a.appointmentNotes,
  };
}

function outcomeJson(
  a: AttemptRow,
): Record<string, unknown> & { result: WrittenTestResult | null } {
  return {
    status: a.status,
    result: a.result,
    actualExamDate: a.actualExamDate ? toIsoDate(a.actualExamDate) : null,
    score: a.score,
    maximumScore: a.maximumScore,
    resultReference: a.resultReference,
    resultNotes: a.resultNotes,
    absenceNotes: a.absenceNotes,
  };
}

function pick(
  obj: Record<string, unknown>,
  keys: string[],
): Record<string, unknown> {
  return Object.fromEntries(keys.map((k) => [k, obj[k]]));
}

/** Results and attendance need an open application (closed: corrections only). */
function assertOpen(application: LockedApplication): void {
  if (!OPEN_STATUSES.includes(application.status)) {
    throw new AppError(
      'CONFLICT',
      'APPLICATION_NOT_OPEN',
      'The application is closed: its exam records can only be corrected by a manager',
      { status: application.status },
    );
  }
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

function denied(message: string): AppError {
  return new AppError('FORBIDDEN', 'TENANT_PERMISSION_DENIED', message);
}

function requestReused(): AppError {
  return new AppError(
    'CONFLICT',
    'REQUEST_ID_REUSED',
    'This request id was already used for a different request',
  );
}

export function attemptNotFound(): AppError {
  return new AppError(
    'NOT_FOUND',
    'WRITTEN_TEST_NOT_FOUND',
    'Written test appointment not found',
  );
}
