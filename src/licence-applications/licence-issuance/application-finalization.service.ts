import { Injectable } from '@nestjs/common';
import { AppError } from '../../common/errors/app-error.js';
import type { RequestMeta } from '../../common/http/request-meta.js';
import { TransactionManager } from '../../prisma/transaction-manager.js';
import type { VerifiedUpload } from '../../storage/storage.service.js';
import type { AuthenticatedTenantUser } from '../../tenant/auth/interfaces/authenticated-tenant-user.js';
import { TenantPermission } from '../../tenant/permissions/tenant-permission.js';
import { tenantRoleHasPermissions } from '../../tenant/permissions/tenant-role-permissions.js';
import { ApplicationAccess } from '../applications/application-access.service.js';
import {
  type LockedApplication,
  OPEN_STATUSES,
} from '../applications/interfaces/licence-application.repository.js';
import {
  type ApplicationResult,
  LicenceApplicationsService,
} from '../applications/licence-applications.service.js';
import {
  ApplicationFinancesService,
  type ClosureInput,
} from '../finances/application-finances.service.js';
import {
  type FinancialSummary,
  settlementBlockers,
  summarize,
} from '../finances/domain/financial-ledger.js';
import {
  PracticalTestProgressService,
  type PracticalTestState,
} from '../practical-tests/practical-test-progress.service.js';
import { WrittenTestProgressService } from '../written-tests/written-test-progress.service.js';
import {
  assertCoverage,
  assertNoIssuanceBlockers,
  coverageMismatch,
  type FinalizationPosition,
  finalizationPosition,
  type IssuanceBlocker,
  type IssuanceClassFact,
  issuanceBlockers,
} from './domain/issuance-rules.js';
import type { IssuanceRow } from './interfaces/licence-issuance.repository.js';
import {
  LicenceIssuanceService,
  type RecordIssuanceInput,
} from './licence-issuance.service.js';

export interface CompleteApplicationInput extends ClosureInput {
  notes?: string | null;
  /** The issuance the user reviewed (refused if it changed meanwhile). */
  licenceIssuanceId?: string | null;
  /** Record the endorsement in the same step (needs both permissions). */
  evidence?: RecordIssuanceInput | null;
}

/** An official appointment still open (blocks completion). */
export interface OpenAppointment {
  kind: 'WRITTEN_TEST' | 'PRACTICAL_TEST';
  attemptId: string;
  status: string;
  scheduledDate: Date;
  vehicleClassCode: string | null;
}

export interface FinalizationReadiness extends FinalizationPosition {
  applicationStatus: string;
  classes: IssuanceClassFact[];
  issuanceBlockers: IssuanceBlocker[];
  issuance: IssuanceRow | null;
  coverage: { missing: string[]; unexpected: string[] } | null;
  openAppointments: OpenAppointment[];
  summary: FinancialSummary;
  financialSequence: number;
}

/**
 * The school's final step: "Mark licence issued & complete application".
 * Completion needs the recorded DMT endorsement covering the current
 * classes, every required practical test passed, no open official
 * appointment and a settled balance (an inline waiver at most); it then runs
 * the one shared terminal path (bookings ended, closure snapshot, status,
 * audit) in a single transaction. Never automatic.
 */
@Injectable()
export class ApplicationFinalizationService {
  constructor(
    private readonly issuance: LicenceIssuanceService,
    private readonly applications: LicenceApplicationsService,
    private readonly finances: ApplicationFinancesService,
    private readonly practicalTests: PracticalTestProgressService,
    private readonly writtenTests: WrittenTestProgressService,
    private readonly access: ApplicationAccess,
    private readonly tx: TransactionManager,
  ) {}

  async readiness(
    actor: AuthenticatedTenantUser,
    applicationId: string,
  ): Promise<FinalizationReadiness> {
    const application = await this.access.readable(actor, applicationId);
    return this.evaluate(actor.tenantId, {
      id: application.id,
      status: application.status,
      financialSequence: application.financialSequence,
    });
  }

  async complete(
    actor: AuthenticatedTenantUser,
    applicationId: string,
    input: CompleteApplicationInput,
    meta: RequestMeta,
  ): Promise<ApplicationResult> {
    await this.issuance.withUpload(
      actor,
      input.evidence?.fileId ?? null,
      // A retry after success: detected before the upload is copied.
      async () =>
        (await this.access.readable(actor, applicationId)).status ===
        'COMPLETED'
          ? true
          : null,
      (verified) =>
        this.tx.run(async () => {
          const application = await this.access.lockWritable(
            actor,
            applicationId,
          );
          // A retry after success returns the closed case.
          if (application.status === 'COMPLETED') {
            return { outcome: true, used: false };
          }
          const used = await this.completeWithin(
            actor,
            application,
            input,
            verified,
            meta,
          );
          return { outcome: true, used };
        }),
    );
    return this.applications.get(actor, applicationId);
  }

  private async completeWithin(
    actor: AuthenticatedTenantUser,
    application: LockedApplication,
    input: CompleteApplicationInput,
    verifiedFile: VerifiedUpload | null,
    meta: RequestMeta,
  ): Promise<boolean> {
    if (application.status !== 'ACTIVE') {
      throw new AppError(
        'CONFLICT',
        OPEN_STATUSES.includes(application.status)
          ? 'APPLICATION_NOT_ACTIVE'
          : 'APPLICATION_ALREADY_FINALIZED',
        `The application is ${application.status}: only an active application can be completed`,
        { status: application.status },
      );
    }
    // The endorsement: given now (shared evidence use case) or recorded.
    let uploadUsed = false;
    if (input.evidence) {
      const recorded = await this.issuance.recordWithin(
        actor,
        application,
        input.evidence,
        verifiedFile,
        meta,
      );
      uploadUsed = recorded.created;
    }
    const issuance = await this.issuance.recorded(
      actor.tenantId,
      application.id,
    );
    if (!issuance) {
      throw new AppError(
        'CONFLICT',
        'OFFICIAL_ENDORSEMENT_NOT_CONFIRMED',
        'Record the DMT-endorsed learner permit before completing the application',
      );
    }
    if (input.licenceIssuanceId && input.licenceIssuanceId !== issuance.id) {
      throw new AppError(
        'CONFLICT',
        'LICENCE_ISSUANCE_CHANGED',
        'The issuance evidence changed meanwhile: review it again',
        { licenceIssuanceId: issuance.id },
      );
    }
    // Current facts under the lock (never a stale readiness view).
    const state = await this.practicalTests.state(
      actor.tenantId,
      application.id,
    );
    const classes = await this.issuance.classFacts(
      actor.tenantId,
      application.id,
      state,
    );
    assertNoIssuanceBlockers(issuanceBlockers(classes));
    assertCoverage(
      issuance.classes.map((c) => c.applicationVehicleClassId),
      classes,
    );
    const open = await this.openAppointments(
      actor.tenantId,
      application.id,
      state,
    );
    if (open.length > 0) {
      throw new AppError(
        'CONFLICT',
        'APPLICATION_OPERATIONAL_ACTIVITY_UNRESOLVED',
        'Record the outcome of (or cancel) the open official appointments first',
        {
          appointments: open.map((a) => ({
            ...a,
            scheduledDate: a.scheduledDate.toISOString().slice(0, 10),
          })),
        },
      );
    }
    await this.applications.terminate(
      actor,
      application,
      'COMPLETED',
      {
        expectedFinancialSequence: input.expectedFinancialSequence,
        financialDisposition: input.financialDisposition,
        financialReason: input.financialReason,
      },
      meta,
      {
        reason: text(input.notes),
        requirePrice: true,
        licenceIssuanceId: issuance.id,
      },
    );
    return uploadUsed;
  }

  /** Capability hints for the readiness view (the server re-checks all). */
  capabilities(actor: AuthenticatedTenantUser, r: FinalizationReadiness) {
    const has = (p: TenantPermission) =>
      tenantRoleHasPermissions(actor.role, [p]);
    const open = OPEN_STATUSES.includes(r.applicationStatus as never);
    const onlyOutstanding =
      r.blockers.length === 1 &&
      r.blockers[0] === 'APPLICATION_OUTSTANDING_BALANCE';
    return {
      canRecordIssuance:
        has(TenantPermission.LICENCE_ISSUANCE_RECORD) &&
        r.label === 'READY_TO_RECORD',
      canAttachDocument:
        r.issuance !== null &&
        has(
          open
            ? TenantPermission.LICENCE_ISSUANCE_RECORD
            : TenantPermission.LICENCE_ISSUANCE_CORRECT,
        ),
      canCorrectIssuance:
        r.issuance !== null && has(TenantPermission.LICENCE_ISSUANCE_CORRECT),
      canVoidIssuance:
        r.issuance !== null &&
        open &&
        has(TenantPermission.LICENCE_ISSUANCE_CORRECT),
      canComplete:
        has(TenantPermission.APPLICATIONS_COMPLETE) &&
        r.label === 'READY_TO_COMPLETE',
      canCompleteWithWaiver:
        has(TenantPermission.APPLICATIONS_COMPLETE) &&
        has(TenantPermission.APPLICATION_BALANCE_WAIVE) &&
        r.label === 'ENDORSED_AWAITING_SETTLEMENT' &&
        onlyOutstanding,
      canRecordPayment:
        open &&
        has(TenantPermission.APPLICATION_PAYMENTS_RECORD) &&
        r.summary.outstanding > 0,
      canWaive:
        open &&
        has(TenantPermission.APPLICATION_BALANCE_WAIVE) &&
        r.summary.outstanding > 0,
      // One dialog: record the endorsement and complete (settled cases).
      canRecordAndComplete:
        has(TenantPermission.LICENCE_ISSUANCE_RECORD) &&
        has(TenantPermission.APPLICATIONS_COMPLETE) &&
        r.label === 'READY_TO_RECORD' &&
        r.blockers.every((b) => b === 'OFFICIAL_ENDORSEMENT_NOT_CONFIRMED'),
      canResolveCredit:
        has(TenantPermission.APPLICATION_PAYMENTS_CORRECT) &&
        r.summary.credit > 0,
      canAbandon:
        open && r.issuance === null && has(TenantPermission.APPLICATIONS_ADMIN),
    };
  }

  // -- helpers -----------------------------------------------------------------

  private async evaluate(
    tenantId: string,
    application: { id: string; status: string; financialSequence: number },
  ): Promise<FinalizationReadiness> {
    const state = await this.practicalTests.state(tenantId, application.id);
    const classes = await this.issuance.classFacts(
      tenantId,
      application.id,
      state,
    );
    const blockers = issuanceBlockers(classes);
    const issuance = await this.issuance.recorded(tenantId, application.id);
    const coverage = issuance
      ? coverageMismatch(
          issuance.classes.map((c) => c.applicationVehicleClassId),
          classes,
        )
      : null;
    const openAppointments = await this.openAppointments(
      tenantId,
      application.id,
      state,
    );
    const summary = summarize(
      await this.finances.position(tenantId, application.id),
    );
    const position = finalizationPosition({
      status: application.status as never,
      issuanceBlockers: blockers,
      issuance: issuance ? { coverageMatches: coverage === null } : null,
      openAppointments: openAppointments.length,
      settlementBlockers: settlementBlockers(summary, { requirePrice: true }),
    });
    return {
      ...position,
      applicationStatus: application.status,
      classes,
      issuanceBlockers: blockers,
      issuance,
      coverage,
      openAppointments,
      summary,
      financialSequence: application.financialSequence,
    };
  }

  private async openAppointments(
    tenantId: string,
    applicationId: string,
    practical: PracticalTestState,
  ): Promise<OpenAppointment[]> {
    const open = (status: string) =>
      status === 'SCHEDULED' || status === 'AWAITING_RESULT';
    const written = await this.writtenTests.state(tenantId, applicationId);
    return [
      ...written.attempts
        .filter((a) => open(a.status))
        .map((a): OpenAppointment => ({
          kind: 'WRITTEN_TEST',
          attemptId: a.id,
          status: a.status,
          scheduledDate: a.scheduledDate,
          vehicleClassCode: null,
        })),
      ...practical.classes.flatMap((c) =>
        c.attempts
          .filter((a) => open(a.status))
          .map((a): OpenAppointment => ({
            kind: 'PRACTICAL_TEST',
            attemptId: a.id,
            status: a.status,
            scheduledDate: a.scheduledDate,
            vehicleClassCode: c.class.code,
          })),
      ),
    ];
  }
}

function text(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}
