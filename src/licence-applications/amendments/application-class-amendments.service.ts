import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../common/clock/clock.js';
import { AppError } from '../../common/errors/app-error.js';
import type { RequestMeta } from '../../common/http/request-meta.js';
import {
  ApplicationVehicleClassStatus,
  ClassAmendmentAction,
  LicenceApplicationStatus,
  PackagePriceReason,
} from '../../generated/prisma/enums.js';
import { TransactionManager } from '../../prisma/transaction-manager.js';
import { TenantAuditAction } from '../../tenant/audit/common/tenant-audit-action.js';
import type { AuthenticatedTenantUser } from '../../tenant/auth/interfaces/authenticated-tenant-user.js';
import { TenantPermission } from '../../tenant/permissions/tenant-permission.js';
import {
  ApplicationAccess,
  assertStatus,
  assertTenantPermission,
} from '../applications/application-access.service.js';
import { normalizeClassCodes } from '../applications/application-rules.js';
import {
  LICENCE_APPLICATION_REPOSITORY,
  type LicenceApplicationRepository,
  OPEN_STATUSES,
} from '../applications/interfaces/licence-application.repository.js';
import {
  type ApplicationResult,
  LicenceApplicationsService,
} from '../applications/licence-applications.service.js';
import { ApplicationFinancesService } from '../finances/application-finances.service.js';
import { MedicalProgressService } from '../medical/medical-progress.service.js';
import { LearnerPermitProgressService } from '../learner-permits/learner-permit-progress.service.js';
import { PracticalApplicationsService } from '../practical-training/practical-applications.service.js';
import { PracticalTestsService } from '../practical-tests/practical-tests.service.js';
import { LicenceIssuanceService } from '../licence-issuance/licence-issuance.service.js';
import { ApplicationStagesService } from '../stages/application-stages.service.js';
import {
  assertPriceAgreed,
  summarize,
} from '../finances/domain/financial-ledger.js';
import { formatLkr, parseLkr } from '../finances/domain/money.js';
import {
  APPLICATION_FINANCE_REPOSITORY,
  type ApplicationFinanceRepository,
} from '../finances/interfaces/application-finance.repository.js';

export interface ClassAmendmentInput {
  expectedFinancialSequence: number;
  add?: string[];
  withdraw?: string[];
  reason: string;
  customerRequestNotes?: string | null;
  /** The new agreed total, or { unchanged: true } to confirm it stays. */
  price: { newAmount?: string; notes?: string | null; unchanged?: boolean };
}

/**
 * Adding or withdrawing requested classes (DRAFT, ACTIVE, ON_HOLD): the only
 * way classes change. Every amendment confirms the package price (a new
 * total or an explicit "unchanged"), never computes it. Withdrawn classes
 * keep their row and history. Class changes, the price revision, the
 * amendment record and audit commit together.
 *
 * Modules with per-class records reconcile them here (stages, medical,
 * permits, practical training) and refuse unsafe changes (e.g. withdrawing a
 * class the applicant is driving for right now).
 */
@Injectable()
export class ApplicationClassAmendmentsService {
  constructor(
    @Inject(LICENCE_APPLICATION_REPOSITORY)
    private readonly applications: LicenceApplicationRepository,
    @Inject(APPLICATION_FINANCE_REPOSITORY)
    private readonly finances: ApplicationFinanceRepository,
    private readonly access: ApplicationAccess,
    private readonly money: ApplicationFinancesService,
    private readonly core: LicenceApplicationsService,
    private readonly stages: ApplicationStagesService,
    private readonly medical: MedicalProgressService,
    private readonly learnerPermits: LearnerPermitProgressService,
    private readonly practical: PracticalApplicationsService,
    private readonly practicalTests: PracticalTestsService,
    private readonly issuance: LicenceIssuanceService,
    private readonly tx: TransactionManager,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async amend(
    actor: AuthenticatedTenantUser,
    id: string,
    input: ClassAmendmentInput,
    meta: RequestMeta,
  ): Promise<ApplicationResult> {
    const add = input.add?.length ? normalizeClassCodes(input.add) : [];
    const withdraw = input.withdraw?.length
      ? normalizeClassCodes(input.withdraw)
      : [];
    if (add.length === 0 && withdraw.length === 0) {
      throw invalid('Add or withdraw at least one class');
    }
    const both = add.filter((code) => withdraw.includes(code));
    if (both.length > 0) {
      throw invalid(`${both.join(', ')} cannot be added and withdrawn at once`);
    }
    const reason = input.reason.trim();
    if (!reason) {
      throw new AppError(
        'BAD_REQUEST',
        'REASON_REQUIRED',
        'Give a reason for the class change',
      );
    }
    const newAmount = priceOf(input.price);
    const priceNotes = input.price.notes?.trim() || null;
    if (newAmount === null && priceNotes) {
      throw invalid('Price notes go with a new total; use the reason instead');
    }
    if (newAmount !== null) {
      assertTenantPermission(
        actor,
        TenantPermission.APPLICATION_PRICE_REVISE,
        'You cannot change the package price',
      );
    }

    await this.tx.run(async () => {
      const application = await this.access.lockWritable(actor, id);
      assertStatus(application, OPEN_STATUSES);
      // Recorded DMT endorsement covers the current classes: never
      // contradicted silently (correct / void the evidence first).
      await this.issuance.assertNotIssued(actor.tenantId, id, null);
      if (application.financialSequence !== input.expectedFinancialSequence) {
        throw new AppError(
          'CONFLICT',
          'APPLICATION_PRICE_REVISION_CONFLICT',
          'The application changed since you loaded it; review and try again',
          { financialSequence: application.financialSequence },
        );
      }
      const summary = summarize(await this.money.position(actor.tenantId, id));
      assertPriceAgreed(summary);

      const version = await this.access.pinnedVersion(application);
      const rows = await this.applications.listVehicleClasses(
        actor.tenantId,
        id,
      );
      const codeOf = new Map(version.vehicleClasses.map((c) => [c.id, c.code]));
      const rowOfCode = new Map(
        rows.map((r) => [codeOf.get(r.vehicleClassId), r]),
      );

      // Withdrawals: only classes currently requested.
      const withdrawn = withdraw.map((code) => {
        const row = rowOfCode.get(code);
        if (!row || row.status === ApplicationVehicleClassStatus.WITHDRAWN) {
          throw new AppError(
            'CONFLICT',
            'VEHICLE_CLASS_NOT_ON_APPLICATION',
            `${code} is not requested on this application`,
            { vehicleClassCodes: [code] },
          );
        }
        if (row.status !== ApplicationVehicleClassStatus.ACTIVE) {
          throw new AppError(
            'CONFLICT',
            'APPLICATION_CLASS_AMENDMENT_NOT_ALLOWED',
            `${code} is completed and cannot be withdrawn`,
            { vehicleClassCodes: [code] },
          );
        }
        return row;
      });

      // Additions: allowed by the pinned version and served by the branch
      // now (classes still requested are reported below, not re-checked).
      const current = rows
        .filter((r) => r.status !== ApplicationVehicleClassStatus.WITHDRAWN)
        .map((r) => r.vehicleClassId);
      const addIds = add.length
        ? await this.access.requestedClassIds(
            actor.tenantId,
            application.branchId,
            version,
            add,
            current,
          )
        : [];
      const reactivate: string[] = [];
      const create: string[] = [];
      for (const vehicleClassId of addIds) {
        const row = rows.find((r) => r.vehicleClassId === vehicleClassId);
        const code = codeOf.get(vehicleClassId)!;
        if (!row) {
          create.push(vehicleClassId);
        } else if (row.status !== ApplicationVehicleClassStatus.WITHDRAWN) {
          throw new AppError(
            'CONFLICT',
            'VEHICLE_CLASS_ALREADY_ON_APPLICATION',
            `${code} is already requested on this application`,
            { vehicleClassCodes: [code] },
          );
        } else if (application.status !== LicenceApplicationStatus.DRAFT) {
          // Its training/test history would need defined semantics first.
          throw new AppError(
            'CONFLICT',
            'VEHICLE_CLASS_READD_NOT_SUPPORTED',
            `${code} was withdrawn; it can only be added back while the application is a draft`,
            { vehicleClassCodes: [code] },
          );
        } else {
          reactivate.push(row.id);
        }
      }

      const remaining =
        current.length - withdrawn.length + reactivate.length + create.length;
      if (remaining < 1) {
        throw new AppError(
          'CONFLICT',
          'APPLICATION_LAST_CLASS_WITHDRAWAL',
          'An application needs at least one class; cancel the application instead',
        );
      }

      // The amendment comes first in the history, its price revision next.
      const amendmentSequence = await this.money.nextSequence(actor, id);
      const priceRevisionId =
        newAmount === null
          ? null
          : await this.money.recordPriceChange(
              actor,
              application,
              newAmount,
              PackagePriceReason.CLASS_AMENDMENT,
              priceNotes,
              meta,
            );

      // A withdrawn class's practical bookings end with it (refused while
      // the applicant is driving for it); its training history stays.
      await this.practical.onClassesWithdrawn(
        actor,
        application,
        withdrawn.map((r) => r.id),
        meta,
      );
      // Their planned practical tests too (an awaited result stays; history
      // and passes are kept).
      await this.practicalTests.onClassesWithdrawn(
        actor,
        application,
        withdrawn.map((r) => r.id),
        meta,
      );

      const now = this.clock.now();
      const created = await this.applications.addVehicleClasses(
        actor.tenantId,
        id,
        create,
      );
      if (reactivate.length) {
        await this.applications.setVehicleClassStatus(
          actor.tenantId,
          id,
          reactivate,
          'ACTIVE',
          now,
        );
      }
      if (withdrawn.length) {
        await this.applications.setVehicleClassStatus(
          actor.tenantId,
          id,
          withdrawn.map((r) => r.id),
          'WITHDRAWN',
          now,
        );
      }
      const amendmentId = await this.finances.createClassAmendment({
        tenantId: actor.tenantId,
        applicationId: id,
        sequence: amendmentSequence,
        reason,
        customerRequestNotes: input.customerRequestNotes?.trim() || null,
        priceRevisionId,
        createdByTenantUserId: actor.id,
        lines: [
          ...[...created.values(), ...reactivate].map((rowId) => ({
            applicationVehicleClassId: rowId,
            action: ClassAmendmentAction.ADD,
          })),
          ...withdrawn.map((r) => ({
            applicationVehicleClassId: r.id,
            action: ClassAmendmentAction.WITHDRAW,
          })),
        ],
      });
      // Class stages for added classes; shared CONDITIONAL determinations
      // were for the old combination.
      const stagesReset = await this.stages.reconcileAfterClassChange(
        actor,
        application,
        version,
      );
      // Medical coverage is per class: an added class is uncovered, a
      // withdrawn one stops counting.
      await this.medical.sync(actor.tenantId, id);
      // Permit coverage is per class too: an added class is uncovered, a
      // withdrawn one stops counting (its permit history stays), and a
      // re-added one needs its earlier entitlement reconfirmed.
      await this.learnerPermits.sync(actor.tenantId, id);
      // Practical training as well: a re-added class starts a new cycle.
      await this.practical.onClassesChanged(
        actor,
        application,
        reactivate,
        meta,
      );
      // Practical test stages for the remaining / added classes.
      await this.practicalTests.onClassesChanged(actor, application, meta);
      // Requested classes are facts later reviews depend on.
      await this.applications.bumpRevision(actor.tenantId, id);
      await this.access.record(actor, application.branchId, id, meta, {
        action: TenantAuditAction.LICENCE_APPLICATION_CLASSES_AMENDED,
        metadata: {
          amendmentId,
          added: add,
          withdrawn: withdraw,
          reason,
          stagesReset,
          price:
            newAmount === null
              ? 'UNCHANGED'
              : {
                  from: formatLkr(summary.agreedPrice!),
                  to: formatLkr(newAmount),
                },
        },
      });
    });
    return this.core.get(actor, id);
  }
}

/** The new total, or null for an explicitly unchanged price. */
function priceOf(price: ClassAmendmentInput['price']): number | null {
  const hasAmount = price.newAmount !== undefined;
  if (hasAmount === Boolean(price.unchanged)) {
    throw new AppError(
      'BAD_REQUEST',
      'CLASS_AMENDMENT_PRICE_REQUIRED',
      'Confirm the package price: give the new total or confirm it is unchanged',
    );
  }
  return hasAmount ? parseLkr(price.newAmount!) : null;
}

function invalid(message: string): AppError {
  return new AppError('BAD_REQUEST', 'INVALID_CLASS_AMENDMENT', message);
}
