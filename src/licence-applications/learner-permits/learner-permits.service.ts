import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../common/clock/clock.js';
import { AppError } from '../../common/errors/app-error.js';
import type { RequestMeta } from '../../common/http/request-meta.js';
import { businessToday, toIsoDate } from '../../common/time/calendar-date.js';
import {
  type LearnerPermitIssuanceType,
  type LicenceApplicationStatus,
  StoredFilePurpose,
} from '../../generated/prisma/enums.js';
import { TransactionManager } from '../../prisma/transaction-manager.js';
import {
  StorageService,
  type VerifiedUpload,
} from '../../storage/storage.service.js';
import type { SignedUrl } from '../../storage/interfaces/object-storage.js';
import {
  type TenantAuditAction,
  TenantAuditAction as Action,
} from '../../tenant/audit/common/tenant-audit-action.js';
import type { AuthenticatedTenantUser } from '../../tenant/auth/interfaces/authenticated-tenant-user.js';
import { TenantPermission } from '../../tenant/permissions/tenant-permission.js';
import { tenantRoleHasPermissions } from '../../tenant/permissions/tenant-role-permissions.js';
import { ApplicationAccess } from '../applications/application-access.service.js';
import {
  type LockedApplication,
  OPEN_STATUSES,
} from '../applications/interfaces/licence-application.repository.js';
import { ApplicationEligibilityService } from '../eligibility/application-eligibility.service.js';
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
import { WrittenTestProgressService } from '../written-tests/written-test-progress.service.js';
import type {
  EntitlementRecord,
  PermitRecord,
} from './domain/permit-coverage.js';
import {
  assertDistinctClasses,
  assertPermitDates,
  type EntitlementInput,
  entitlementValues,
  type EntitlementValues,
} from './domain/permit-rules.js';
import { duplicateCurrent } from './domain/permit-rules.js';
import {
  type EntitlementChange,
  LEARNER_PERMIT_REPOSITORY,
  type LearnerPermitRepository,
  type PermitView,
} from './interfaces/learner-permit.repository.js';
import {
  type LearnerPermitState,
  LearnerPermitProgressService,
} from './learner-permit-progress.service.js';
import {
  type ClassPermitReadiness,
  LearnerPermitReadinessService,
  type ReadinessSubject,
} from './learner-permit-readiness.service.js';

export interface PermitFields {
  permitNumber?: string | null;
  issuedDate: Date;
  expiryDate: Date;
  issuingOffice?: string | null;
  notes?: string | null;
}

export interface RecordPermitInput extends PermitFields {
  requestId: string;
  issuanceType: 'INITIAL' | 'ADDITIONAL_CLASS';
  entitlements: EntitlementInput[];
  fileId?: string | null;
  prerequisiteReconciliation?: { reason: string } | null;
}

export interface SubsequentPermitInput extends PermitFields {
  requestId: string;
  issuanceType: 'EXTENSION' | 'REPLACEMENT' | 'REISSUE';
  scope: 'WHOLE_PERMIT' | 'SELECTED_CLASSES';
  entitlements: EntitlementInput[];
  fileId?: string | null;
  priceChange?: FeeInput | null;
}

export interface FeeInput {
  amount: string;
  expectedFinancialSequence: number;
  notes?: string | null;
}

export interface ContinuityInput {
  continuity: 'NEW_PERIOD' | 'CONTINUED';
  recognisedLearnerSinceDate?: Date | null;
  reference: string;
  notes?: string | null;
}

export interface CorrectionInput {
  expectedVersion: number;
  reason: string;
  permitNumber?: string | null;
  issuedDate?: Date;
  expiryDate?: Date;
  issuingOffice?: string | null;
  notes?: string | null;
  entitlements?: EntitlementCorrection[];
}

export interface EntitlementCorrection {
  entitlementId: string;
  /** The entitlement's version as loaded (its own changes don't bump the permit). */
  expectedVersion: number;
  entitlementIssuedDate?: Date;
  entitlementExpiryDate?: Date | null;
  continuity?: EntitlementInput['continuity'];
  recognisedLearnerSinceDate?: Date | null;
  continuityReference?: string | null;
  officialRestrictions?: string | null;
  notes?: string | null;
}

export interface StatusChangeInput {
  status: 'CANCELLED' | 'REVOKED';
  effectiveDate?: Date | null;
  authorityReference?: string | null;
  reason: string;
  entitlementIds?: string[] | null;
}

export interface PermitOverview {
  applicationStatus: LicenceApplicationStatus;
  state: LearnerPermitState;
  classes: ClassPermitReadiness[];
  permits: PermitView[];
  guidelines: Awaited<
    ReturnType<ApplicationEligibilityService['guidelinesAt']>
  >;
}

export interface CommandOutcome {
  applicationId: string;
  permitId: string;
  financialReviewRequired?: boolean;
  uncoveredClassCodes?: string[];
}

const SUBSEQUENT_TYPES: readonly LearnerPermitIssuanceType[] = [
  'EXTENSION',
  'REPLACEMENT',
  'REISSUE',
];

const has = (actor: AuthenticatedTenantUser, p: TenantPermission) =>
  tenantRoleHasPermissions(actor.role, [p]);

/**
 * Learner permits of an application (Chunk 13). The school records permits
 * the DMT issued (it never issues, renews or validates them); each class on
 * a permit keeps its own official dates. History is never rewritten: later
 * documents supersede earlier entitlements, corrections keep the old values
 * in events, entry errors are voided. Every change runs under the
 * application lock (the same lock as class amendments), audits and
 * re-derives the LEARNER_PERMIT stage; closed applications only take
 * privileged corrections.
 */
@Injectable()
export class LearnerPermitsService {
  constructor(
    @Inject(LEARNER_PERMIT_REPOSITORY)
    private readonly permits: LearnerPermitRepository,
    @Inject(APPLICATION_FINANCE_REPOSITORY)
    private readonly financeRepo: ApplicationFinanceRepository,
    private readonly access: ApplicationAccess,
    private readonly progress: LearnerPermitProgressService,
    private readonly readiness: LearnerPermitReadinessService,
    private readonly eligibility: ApplicationEligibilityService,
    private readonly writtenTests: WrittenTestProgressService,
    private readonly finances: ApplicationFinancesService,
    private readonly storage: StorageService,
    private readonly tx: TransactionManager,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  // -- reads -------------------------------------------------------------------

  async overview(
    actor: AuthenticatedTenantUser,
    applicationId: string,
    date?: Date,
  ): Promise<PermitOverview> {
    const application = await this.access.readable(actor, applicationId);
    const subject = subjectOf(application);
    const at = date ?? this.today();
    return {
      applicationStatus: application.status,
      state: await this.progress.state(actor.tenantId, applicationId, at),
      classes: await this.readiness.forApplication(actor.tenantId, subject, at),
      permits: await this.permits.views(actor.tenantId, applicationId),
      guidelines: await this.eligibility.guidelinesAt(
        actor.tenantId,
        subject,
        'LEARNER_PERMIT',
        at,
      ),
    };
  }

  async readinessOf(
    actor: AuthenticatedTenantUser,
    applicationId: string,
    date?: Date,
  ): Promise<ClassPermitReadiness[]> {
    const application = await this.access.readable(actor, applicationId);
    return this.readiness.forApplication(
      actor.tenantId,
      subjectOf(application),
      date ?? this.today(),
    );
  }

  async classReadiness(
    actor: AuthenticatedTenantUser,
    applicationId: string,
    applicationVehicleClassId: string,
    date?: Date,
  ): Promise<ClassPermitReadiness> {
    const application = await this.access.readable(actor, applicationId);
    const readiness = await this.readiness.forClass(
      actor.tenantId,
      subjectOf(application),
      applicationVehicleClassId,
      date ?? this.today(),
    );
    if (!readiness) {
      throw new AppError(
        'NOT_FOUND',
        'LEARNER_PERMIT_CLASS_NOT_IN_APPLICATION',
        'That class is not on this application',
      );
    }
    return readiness;
  }

  async permit(
    actor: AuthenticatedTenantUser,
    permitId: string,
  ): Promise<PermitView> {
    const row = await this.permits.findPermit(actor.tenantId, permitId);
    if (!row) throw permitNotFound();
    await asPermitNotFound(this.access.readable(actor, row.applicationId));
    const view = (
      await this.permits.views(actor.tenantId, row.applicationId)
    ).find((p) => p.id === permitId);
    return view!;
  }

  /** A short-lived link to the permit's copy (audited). */
  async fileUrl(
    actor: AuthenticatedTenantUser,
    permitId: string,
    meta: RequestMeta,
  ): Promise<SignedUrl> {
    const row = await this.permits.findPermit(actor.tenantId, permitId);
    if (!row) throw permitNotFound();
    const application = await asPermitNotFound(
      this.access.readable(actor, row.applicationId),
    );
    if (!row.fileId) {
      throw new AppError(
        'NOT_FOUND',
        'LEARNER_PERMIT_FILE_NOT_FOUND',
        'No copy is attached to this permit',
      );
    }
    const url = await this.storage.signedUrl(
      actor.tenantId,
      row.fileId,
      'inline',
    );
    await this.access.record(
      actor,
      application.branch.id,
      application.id,
      meta,
      {
        action: Action.LEARNER_PERMIT_FILE_VIEWED,
        metadata: { permitId, fileId: row.fileId },
      },
    );
    return url;
  }

  // -- recording ---------------------------------------------------------------

  /** Records a permit the DMT issued (initial or another class's document). */
  async record(
    actor: AuthenticatedTenantUser,
    applicationId: string,
    input: RecordPermitInput,
    meta: RequestMeta,
  ): Promise<CommandOutcome> {
    assertDistinctClasses(
      input.entitlements.map((e) => e.applicationVehicleClassId),
    );
    assertPermitDates(input.issuedDate, input.expiryDate, this.today());
    const values = input.entitlements.map((e) => entitlementValues(e, input));
    const replayOf = async () => {
      const previous = await this.permits.findPermitByRequest(
        actor.tenantId,
        input.requestId,
      );
      if (!previous) return null;
      if (
        previous.applicationId !== applicationId ||
        SUBSEQUENT_TYPES.includes(previous.issuanceType)
      ) {
        throw requestReused();
      }
      return { applicationId, permitId: previous.id };
    };
    return this.withUpload(actor, input.fileId ?? null, replayOf, (verified) =>
      this.tx.run(async () => {
        const application = await this.access.lockWritable(
          actor,
          applicationId,
        );
        const replay = await replayOf();
        if (replay) return { outcome: replay, used: false };
        assertOpen(application);
        const state = await this.progress.state(actor.tenantId, applicationId);
        const stageId = assertRequired(state);
        this.assertClasses(state, values, null);
        const live = state.permits.filter((p) => p.status !== 'VOIDED');
        if (input.issuanceType === 'INITIAL' && live.length > 0) {
          throw new AppError(
            'CONFLICT',
            'LEARNER_PERMIT_INITIAL_ALREADY_RECORDED',
            'A permit is already recorded: record another class document or a subsequent permit instead',
          );
        }
        const reconciliation = await this.prerequisite(
          actor,
          applicationId,
          input.issuedDate,
          input.prerequisiteReconciliation?.reason,
        );
        const fileId = verified
          ? (await this.storage.markAvailable(actor.tenantId, verified)).id
          : null;
        const permitId = await this.permits.createPermit({
          tenantId: actor.tenantId,
          applicationId,
          applicationStageId: stageId,
          permitNumber: optional(input.permitNumber),
          issuedDate: input.issuedDate,
          expiryDate: input.expiryDate,
          issuingOffice: optional(input.issuingOffice),
          issuanceType: input.issuanceType,
          previousPermitId: null,
          prerequisiteReconciliationReason: reconciliation,
          fileId,
          notes: optional(input.notes),
          clientRequestId: input.requestId,
          recordedByTenantUserId: actor.id,
        });
        await this.createEntitlements(
          actor,
          applicationId,
          permitId,
          values,
          new Map(),
        );
        await this.permits.addEvent({
          ...this.eventBase(actor, applicationId, permitId),
          kind: 'RECORDED',
          fileId,
          next: { classes: classCodes(state, values) },
        });
        await this.audit(
          actor,
          application,
          meta,
          Action.LEARNER_PERMIT_RECORDED,
          {
            permitId,
            issuanceType: input.issuanceType,
            issuedDate: toIsoDate(input.issuedDate),
            expiryDate: toIsoDate(input.expiryDate),
            classes: classCodes(state, values),
            withCopy: fileId !== null,
          },
        );
        if (reconciliation) {
          await this.audit(
            actor,
            application,
            meta,
            Action.LEARNER_PERMIT_PREREQUISITE_RECONCILED,
            { permitId, reason: reconciliation },
          );
        }
        await this.progress.sync(actor.tenantId, applicationId);
        return {
          outcome: { applicationId, permitId },
          used: verified !== null,
        };
      }),
    );
  }

  /** The DMT endorsed more classes on an existing permit. */
  async endorse(
    actor: AuthenticatedTenantUser,
    permitId: string,
    entitlements: EntitlementInput[],
    meta: RequestMeta,
  ): Promise<CommandOutcome> {
    assertDistinctClasses(entitlements.map((e) => e.applicationVehicleClassId));
    return this.onPermit(
      actor,
      permitId,
      meta,
      false,
      async (application, permit, state) => {
        assertRequired(state);
        if (permit.status !== 'RECORDED') throw permitNotInForce(permit);
        const values = entitlements.map((e) => entitlementValues(e, permit));
        // A retry (double submission) finds its own identical entitlements.
        const fresh = values.filter((v) => {
          const current = state.entitlements.find(
            (e) =>
              e.isCurrent &&
              e.applicationVehicleClassId === v.applicationVehicleClassId,
          );
          return !(
            current &&
            current.permitId === permit.id &&
            sameValues(current, v)
          );
        });
        if (fresh.length === 0) return null;
        this.assertClasses(state, fresh, null);
        await this.createEntitlements(
          actor,
          application.id,
          permit.id,
          fresh,
          new Map(),
        );
        await this.permits.addEvent({
          ...this.eventBase(actor, application.id, permit.id),
          kind: 'ENTITLEMENT_ADDED',
          next: { classes: classCodes(state, fresh) },
        });
        return {
          action: Action.LEARNER_PERMIT_ENTITLEMENT_ADDED,
          metadata: {
            permitId: permit.id,
            classes: classCodes(state, fresh),
            entitlementIssuedDates: fresh.map((v) =>
              toIsoDate(v.entitlementIssuedDate),
            ),
          },
        };
      },
    );
  }

  /**
   * A replacement, extension or reissue the DMT confirmed: a new document
   * linked to the earlier one. Listed classes move to it (their current
   * entitlement is superseded and linked); with WHOLE_PERMIT the earlier
   * document is superseded and its unlisted classes lose coverage (reported).
   * All or nothing, with an optional agreed fee.
   */
  async subsequent(
    actor: AuthenticatedTenantUser,
    permitId: string,
    input: SubsequentPermitInput,
    meta: RequestMeta,
  ): Promise<CommandOutcome> {
    assertDistinctClasses(
      input.entitlements.map((e) => e.applicationVehicleClassId),
    );
    assertPermitDates(input.issuedDate, input.expiryDate, this.today());
    for (const e of input.entitlements) {
      if (!e.continuity) {
        throw new AppError(
          'BAD_REQUEST',
          'LEARNER_PERMIT_CONTINUITY_REQUIRED',
          'Say whether the DMT recognises the earlier learner period, starts a new one, or has not confirmed it yet',
        );
      }
    }
    const values = input.entitlements.map((e) => entitlementValues(e, input));
    if (input.priceChange) this.assertFeePermission(actor);
    const replayOf = async () => {
      const previous = await this.permits.findPermitByRequest(
        actor.tenantId,
        input.requestId,
      );
      if (!previous) return null;
      if (previous.previousPermitId !== permitId) throw requestReused();
      if (
        input.priceChange &&
        !(await this.financeRepo.permitFeeRevisionFor(
          actor.tenantId,
          previous.id,
        ))
      ) {
        throw new AppError(
          'CONFLICT',
          'LEARNER_PERMIT_ALREADY_RECORDED',
          'This permit was already recorded without a fee: add the fee separately',
          { permitId: previous.id },
        );
      }
      return { applicationId: previous.applicationId, permitId: previous.id };
    };
    const old = await this.permits.findPermit(actor.tenantId, permitId);
    if (!old) throw permitNotFound();
    return this.withUpload(actor, input.fileId ?? null, replayOf, (verified) =>
      this.tx.run(async () => {
        const application = await asPermitNotFound(
          this.access.lockWritable(actor, old.applicationId),
        );
        const replay = await replayOf();
        if (replay) return { outcome: replay, used: false };
        assertOpen(application);
        const state = await this.progress.state(actor.tenantId, application.id);
        const stageId = assertRequired(state);
        const previous = state.permits.find((p) => p.id === permitId)!;
        if (previous.status === 'SUPERSEDED' || previous.status === 'VOIDED') {
          throw new AppError(
            'CONFLICT',
            'LEARNER_PERMIT_REPLACEMENT_CONFLICT',
            `This permit is ${previous.status.toLowerCase()}: follow the current document instead`,
          );
        }
        if (input.issuedDate < previous.issuedDate) {
          throw new AppError(
            'BAD_REQUEST',
            'LEARNER_PERMIT_INVALID_DATE_RANGE',
            'A subsequent permit cannot be issued before the permit it follows',
          );
        }
        const now = this.clock.now();
        const onOld = state.entitlements.filter(
          (e) => e.isCurrent && e.permitId === permitId,
        );
        // Listed classes: superseded on the earlier document, or new; a
        // class current on another document can't move from here.
        const predecessors = new Map<string, string>();
        for (const v of values) {
          const current = state.entitlements.find(
            (e) =>
              e.isCurrent &&
              e.applicationVehicleClassId === v.applicationVehicleClassId,
          );
          if (current && current.permitId !== permitId) {
            throw new AppError(
              'CONFLICT',
              'LEARNER_PERMIT_REPLACEMENT_CONFLICT',
              'A listed class is current on another permit: record the subsequent permit from that one',
              { applicationVehicleClassId: v.applicationVehicleClassId },
            );
          }
          if (current)
            predecessors.set(v.applicationVehicleClassId, current.id);
        }
        this.assertClasses(state, values, predecessors);
        const unmapped =
          input.scope === 'WHOLE_PERMIT'
            ? onOld.filter(
                (e) => !predecessors.has(e.applicationVehicleClassId),
              )
            : [];
        for (const e of [
          ...onOld.filter((e) => predecessors.has(e.applicationVehicleClassId)),
          ...unmapped,
        ]) {
          await this.supersede(actor, application.id, e, now);
        }
        if (input.scope === 'WHOLE_PERMIT' && previous.status === 'RECORDED') {
          await this.permits.updatePermit(
            actor.tenantId,
            application.id,
            permitId,
            {
              status: 'SUPERSEDED',
              statusRecordedAt: now,
              statusRecordedByTenantUserId: actor.id,
            },
          );
        }
        const fileId = verified
          ? (await this.storage.markAvailable(actor.tenantId, verified)).id
          : null;
        const newId = await this.permits.createPermit({
          tenantId: actor.tenantId,
          applicationId: application.id,
          applicationStageId: stageId,
          permitNumber: optional(input.permitNumber),
          issuedDate: input.issuedDate,
          expiryDate: input.expiryDate,
          issuingOffice: optional(input.issuingOffice),
          issuanceType: input.issuanceType,
          previousPermitId: permitId,
          prerequisiteReconciliationReason: null,
          fileId,
          notes: optional(input.notes),
          clientRequestId: input.requestId,
          recordedByTenantUserId: actor.id,
        });
        await this.createEntitlements(
          actor,
          application.id,
          newId,
          values,
          predecessors,
        );
        const uncovered = unmapped.map((e) =>
          codeOf(state, e.applicationVehicleClassId),
        );
        await this.permits.addEvent({
          ...this.eventBase(actor, application.id, permitId),
          kind: 'SUPERSEDED',
          next: {
            byPermitId: newId,
            scope: input.scope,
            classes: classCodes(state, values),
            uncoveredClasses: uncovered,
          },
        });
        await this.permits.addEvent({
          ...this.eventBase(actor, application.id, newId),
          kind: 'RECORDED',
          fileId,
          next: { follows: permitId, classes: classCodes(state, values) },
        });
        if (input.priceChange) {
          await this.applyFee(
            actor,
            application,
            newId,
            input.priceChange,
            meta,
          );
        }
        await this.audit(
          actor,
          application,
          meta,
          SUBSEQUENT_ACTION[input.issuanceType],
          {
            permitId: newId,
            previousPermitId: permitId,
            scope: input.scope,
            issuedDate: toIsoDate(input.issuedDate),
            expiryDate: toIsoDate(input.expiryDate),
            classes: classCodes(state, values),
            continuity: Object.fromEntries(
              values.map((v) => [
                codeOf(state, v.applicationVehicleClassId),
                v.continuity,
              ]),
            ),
            uncoveredClasses: uncovered,
            fee: input.priceChange ? input.priceChange.amount : null,
          },
        );
        await this.progress.sync(actor.tenantId, application.id);
        return {
          outcome: {
            applicationId: application.id,
            permitId: newId,
            uncoveredClassCodes: uncovered,
          },
          used: verified !== null,
        };
      }),
    );
  }

  /** The DMT confirmed how an unconfirmed learner period counts. */
  async confirmContinuity(
    actor: AuthenticatedTenantUser,
    entitlementId: string,
    input: ContinuityInput,
    meta: RequestMeta,
  ): Promise<CommandOutcome> {
    return this.onEntitlement(
      actor,
      entitlementId,
      meta,
      async (application, permit, entitlement, state) => {
        if (entitlement.continuity !== 'UNCONFIRMED') {
          throw new AppError(
            'CONFLICT',
            'LEARNER_PERMIT_CONTINUITY_ALREADY_CONFIRMED',
            'The learner period of this entitlement is already confirmed: correct it instead',
          );
        }
        if (entitlement.status === 'VOIDED') throw entitlementNotFound();
        if (!entitlement.isCurrent || entitlement.status !== 'RECORDED') {
          throw new AppError(
            'CONFLICT',
            'LEARNER_PERMIT_ENTITLEMENT_NOT_IN_FORCE',
            'Only a current entitlement can have its learner period confirmed',
          );
        }
        const reference = required(
          input.reference,
          'Give the DMT confirmation reference',
        );
        const values = entitlementValues(
          {
            ...entitlementInputOf(entitlement),
            continuity: input.continuity,
            recognisedLearnerSinceDate:
              input.recognisedLearnerSinceDate ?? null,
            continuityReference: reference,
          },
          permit,
        );
        await this.permits.updateEntitlement(
          actor.tenantId,
          application.id,
          entitlement.id,
          {
            continuity: values.continuity,
            recognisedLearnerSinceDate: values.recognisedLearnerSinceDate,
            continuityReference: reference,
            continuityConfirmedAt: this.clock.now(),
            continuityConfirmedByTenantUserId: actor.id,
          },
        );
        await this.permits.addEvent({
          ...this.eventBase(actor, application.id, permit.id),
          entitlementId: entitlement.id,
          kind: 'CONTINUITY_CONFIRMED',
          previous: {
            continuity: 'UNCONFIRMED',
            recognisedLearnerSinceDate: null,
          },
          next: {
            continuity: values.continuity,
            recognisedLearnerSinceDate: isoOrNull(
              values.recognisedLearnerSinceDate,
            ),
            reference,
          },
          notes: optional(input.notes),
        });
        return {
          action: Action.LEARNER_PERMIT_CONTINUITY_CONFIRMED,
          metadata: {
            permitId: permit.id,
            entitlementId: entitlement.id,
            class: codeOf(state, entitlement.applicationVehicleClassId),
            continuity: values.continuity,
            recognisedLearnerSinceDate: isoOrNull(
              values.recognisedLearnerSinceDate,
            ),
          },
        };
      },
    );
  }

  /**
   * After a class was withdrawn and added back, staff confirm its earlier
   * entitlement still applies (otherwise record a new one).
   */
  async reconfirm(
    actor: AuthenticatedTenantUser,
    entitlementId: string,
    reason: string,
    meta: RequestMeta,
  ): Promise<CommandOutcome> {
    const why = required(reason, 'Give a reason');
    return this.onEntitlement(
      actor,
      entitlementId,
      meta,
      async (application, permit, entitlement, state) => {
        const row = state.rows.find(
          (r) => r.entitlement?.id === entitlement.id,
        );
        if (!row || row.coverage !== 'REVIEW_REQUIRED') {
          throw new AppError(
            'CONFLICT',
            'LEARNER_PERMIT_RECONFIRMATION_NOT_REQUIRED',
            'This entitlement does not need reconfirming',
          );
        }
        await this.permits.updateEntitlement(
          actor.tenantId,
          application.id,
          entitlement.id,
          {
            // Never before the withdrawal it answers (whatever the clock skew
            // between the app and the database stamping the withdrawal).
            confirmedAt: new Date(
              Math.max(
                this.clock.now().getTime(),
                (row.class.lastWithdrawnAt?.getTime() ?? 0) + 1,
              ),
            ),
          },
        );
        await this.permits.addEvent({
          ...this.eventBase(actor, application.id, permit.id),
          entitlementId: entitlement.id,
          kind: 'RECONFIRMED',
          notes: why,
        });
        return {
          action: Action.LEARNER_PERMIT_ENTITLEMENT_RECONFIRMED,
          metadata: {
            permitId: permit.id,
            entitlementId: entitlement.id,
            class: row.class.code,
            reason: why,
          },
        };
      },
    );
  }

  /** Attaches or replaces the permit's optional copy (the old file stays). */
  async attachFile(
    actor: AuthenticatedTenantUser,
    permitId: string,
    fileId: string,
    meta: RequestMeta,
  ): Promise<CommandOutcome> {
    const permit = await this.permits.findPermit(actor.tenantId, permitId);
    if (!permit) throw permitNotFound();
    return this.storage.attach(
      actor.tenantId,
      fileId,
      StoredFilePurpose.APPLICATION_DOCUMENT,
      (verified) =>
        this.onPermit(
          actor,
          permitId,
          meta,
          false,
          async (application, current) => {
            if (current.status === 'VOIDED') throw permitNotInForce(current);
            const file = await this.storage.markAvailable(
              actor.tenantId,
              verified,
            );
            await this.permits.updatePermit(
              actor.tenantId,
              application.id,
              permitId,
              {
                fileId: file.id,
              },
            );
            await this.permits.addEvent({
              ...this.eventBase(actor, application.id, permitId),
              kind: 'FILE_ATTACHED',
              fileId: file.id,
              previous: { hasCopy: current.fileId !== null },
              next: { hasCopy: true },
            });
            return {
              action: Action.LEARNER_PERMIT_DOCUMENT_UPDATED,
              metadata: {
                permitId,
                fileId: file.id,
                replacedFileId: current.fileId,
              },
            };
          },
        ),
    );
  }

  // -- lifecycle (privileged) --------------------------------------------------

  /**
   * Corrects recorded official details or class dates (entry errors).
   * Every rule is re-checked; the old values stay in the events. Never a
   * new official issuance.
   */
  async correct(
    actor: AuthenticatedTenantUser,
    permitId: string,
    input: CorrectionInput,
    meta: RequestMeta,
  ): Promise<CommandOutcome> {
    const reason = required(input.reason, 'Give a reason for the correction');
    let financialReviewRequired = false;
    const outcome = await this.onPermit(
      actor,
      permitId,
      meta,
      true,
      async (application, permit, state) => {
        if (permit.status === 'VOIDED') throw permitNotInForce(permit);
        if (permit.version !== input.expectedVersion)
          throw concurrent(permit.version);
        const next = {
          permitNumber: pick(input.permitNumber, permit.permitNumber, optional),
          issuedDate: input.issuedDate ?? permit.issuedDate,
          expiryDate: input.expiryDate ?? permit.expiryDate,
          issuingOffice: pick(
            input.issuingOffice,
            permit.issuingOffice,
            optional,
          ),
          notes: pick(input.notes, permit.notes, optional),
        };
        assertPermitDates(next.issuedDate, next.expiryDate, this.today());
        const permitChange = changed(permit, next);

        const own = state.entitlements.filter((e) => e.permitId === permit.id);
        const corrections = new Map(
          (input.entitlements ?? []).map((c) => [c.entitlementId, c]),
        );
        for (const id of corrections.keys()) {
          if (!own.some((e) => e.id === id)) throw entitlementNotFound();
        }
        const entitlementChanges: {
          entitlement: EntitlementRecord;
          change: EntitlementChange;
        }[] = [];
        for (const e of own) {
          const c = corrections.get(e.id);
          if (c && c.expectedVersion !== e.version) throw concurrent(e.version);
          if (e.status === 'VOIDED') continue;
          const base = entitlementInputOf(e);
          const merged: EntitlementInput = c
            ? {
                ...base,
                entitlementIssuedDate:
                  c.entitlementIssuedDate ?? base.entitlementIssuedDate,
                entitlementExpiryDate:
                  c.entitlementExpiryDate === undefined
                    ? base.entitlementExpiryDate
                    : c.entitlementExpiryDate,
                continuity: c.continuity ?? base.continuity,
                // NEW_PERIOD / UNCONFIRMED derive it (from the possibly
                // corrected issue date); only CONTINUED keeps a stored one.
                recognisedLearnerSinceDate:
                  c.recognisedLearnerSinceDate === undefined
                    ? (c.continuity ?? base.continuity) === 'CONTINUED'
                      ? base.recognisedLearnerSinceDate
                      : null
                    : c.recognisedLearnerSinceDate,
                continuityReference:
                  c.continuityReference === undefined
                    ? base.continuityReference
                    : c.continuityReference,
                officialRestrictions:
                  c.officialRestrictions === undefined
                    ? base.officialRestrictions
                    : c.officialRestrictions,
                notes: c.notes === undefined ? base.notes : c.notes,
              }
            : base;
          const values = entitlementValues(merged, next);
          const change = changed(e, {
            entitlementIssuedDate: values.entitlementIssuedDate,
            entitlementExpiryDate: values.entitlementExpiryDate,
            continuity: values.continuity,
            recognisedLearnerSinceDate: values.recognisedLearnerSinceDate,
            continuityReference: values.continuityReference,
            officialRestrictions: values.officialRestrictions,
            notes: values.notes,
          });
          if (Object.keys(change).length > 0)
            entitlementChanges.push({ entitlement: e, change });
        }
        if (
          Object.keys(permitChange).length === 0 &&
          entitlementChanges.length === 0
        ) {
          return null;
        }
        if (
          !(await this.permits.updatePermit(
            actor.tenantId,
            application.id,
            permit.id,
            permitChange,
            input.expectedVersion,
          ))
        ) {
          throw concurrent(permit.version);
        }
        if (Object.keys(permitChange).length > 0) {
          await this.permits.addEvent({
            ...this.eventBase(actor, application.id, permit.id),
            kind: 'CORRECTED',
            previous: json(pickKeys(permit, permitChange)),
            next: json(permitChange),
            notes: reason,
          });
        }
        for (const { entitlement, change } of entitlementChanges) {
          await this.permits.updateEntitlement(
            actor.tenantId,
            application.id,
            entitlement.id,
            change,
          );
          await this.permits.addEvent({
            ...this.eventBase(actor, application.id, permit.id),
            entitlementId: entitlement.id,
            kind: 'CORRECTED',
            previous: json(pickKeys(entitlement, change)),
            next: json(change),
            notes: reason,
          });
        }
        financialReviewRequired =
          (await this.financeRepo.permitFeeRevisionFor(
            actor.tenantId,
            permit.id,
          )) !== null;
        if (financialReviewRequired) {
          await this.audit(
            actor,
            application,
            meta,
            Action.LEARNER_PERMIT_FINANCIAL_REVIEW_REQUIRED,
            {
              permitId: permit.id,
              reason: 'PERMIT_CORRECTED',
            },
          );
        }
        return {
          action: Action.LEARNER_PERMIT_CORRECTED,
          metadata: {
            permitId: permit.id,
            reason,
            permitFields: Object.keys(permitChange),
            entitlements: entitlementChanges.map(({ entitlement, change }) => ({
              entitlementId: entitlement.id,
              class: codeOf(state, entitlement.applicationVehicleClassId),
              fields: Object.keys(change),
            })),
            // Future training sessions / practical tests recorded against the
            // old dates should be reviewed.
            downstreamReviewRequired: true,
          },
        };
      },
    );
    return { ...outcome, financialReviewRequired };
  }

  /** Records an official cancellation / revocation the DMT reported. */
  async recordStatusChange(
    actor: AuthenticatedTenantUser,
    permitId: string,
    input: StatusChangeInput,
    meta: RequestMeta,
  ): Promise<CommandOutcome> {
    const reason = required(
      input.reason,
      'Give the reason the authority reported',
    );
    return this.onPermit(
      actor,
      permitId,
      meta,
      true,
      async (application, permit, state) => {
        if (permit.status !== 'RECORDED') throw permitNotInForce(permit);
        if (input.effectiveDate && input.effectiveDate < permit.issuedDate) {
          throw new AppError(
            'BAD_REQUEST',
            'LEARNER_PERMIT_INVALID_DATE_RANGE',
            'The effective date cannot be before the permit was issued',
          );
        }
        const now = this.clock.now();
        const own = state.entitlements.filter((e) => e.permitId === permit.id);
        const whole =
          !input.entitlementIds || input.entitlementIds.length === 0;
        const targets = whole
          ? own.filter((e) => e.isCurrent && e.status === 'RECORDED')
          : input.entitlementIds!.map((id) => {
              const e = own.find((x) => x.id === id);
              if (!e) throw entitlementNotFound();
              if (!e.isCurrent || e.status !== 'RECORDED') {
                throw new AppError(
                  'CONFLICT',
                  'LEARNER_PERMIT_ENTITLEMENT_NOT_IN_FORCE',
                  'Only a current entitlement in force can be cancelled or revoked',
                );
              }
              return e;
            });
        const statusFields = {
          statusEffectiveDate: input.effectiveDate ?? null,
          statusRecordedAt: now,
        };
        if (whole) {
          await this.permits.updatePermit(
            actor.tenantId,
            application.id,
            permit.id,
            {
              status: input.status,
              statusReason: reason,
              statusReference: optional(input.authorityReference),
              statusRecordedByTenantUserId: actor.id,
              ...statusFields,
            },
          );
        }
        for (const e of targets) {
          await this.permits.updateEntitlement(
            actor.tenantId,
            application.id,
            e.id,
            {
              status: input.status,
              ...statusFields,
            },
          );
        }
        await this.permits.addEvent({
          ...this.eventBase(actor, application.id, permit.id),
          kind: 'STATUS_RECORDED',
          next: {
            status: input.status,
            effectiveDate: isoOrNull(input.effectiveDate ?? null),
            authorityReference: optional(input.authorityReference),
            scope: whole ? 'WHOLE_PERMIT' : 'SELECTED_CLASSES',
            classes: targets.map((e) =>
              codeOf(state, e.applicationVehicleClassId),
            ),
          },
          notes: reason,
        });
        return {
          action: Action.LEARNER_PERMIT_STATUS_RECORDED,
          metadata: {
            permitId: permit.id,
            status: input.status,
            effectiveDate: isoOrNull(input.effectiveDate ?? null),
            scope: whole ? 'WHOLE_PERMIT' : 'SELECTED_CLASSES',
            classes: targets.map((e) =>
              codeOf(state, e.applicationVehicleClassId),
            ),
            reason,
          },
        };
      },
    );
  }

  /**
   * Voids a permit entered in error (local only, never an official act).
   * Refused when it replaced earlier records: voiding would silently revive
   * them, so correct it instead.
   */
  async void(
    actor: AuthenticatedTenantUser,
    permitId: string,
    reason: string,
    meta: RequestMeta,
  ): Promise<CommandOutcome> {
    const why = required(reason, 'Give a reason');
    let financialReviewRequired = false;
    const outcome = await this.onPermit(
      actor,
      permitId,
      meta,
      true,
      async (application, permit, state) => {
        if (permit.status !== 'RECORDED') throw permitNotInForce(permit);
        const own = state.entitlements.filter((e) => e.permitId === permit.id);
        const previous = permit.previousPermitId
          ? state.permits.find((p) => p.id === permit.previousPermitId)
          : null;
        if (
          own.some((e) => e.previousEntitlementId) ||
          previous?.status === 'SUPERSEDED'
        ) {
          throw new AppError(
            'CONFLICT',
            'LEARNER_PERMIT_REPLACEMENT_CONFLICT',
            'This permit replaced earlier records: correct it instead of voiding it',
          );
        }
        const ownIds = new Set(own.map((e) => e.id));
        if (
          state.permits.some((p) => p.previousPermitId === permit.id) ||
          state.entitlements.some(
            (e) =>
              e.previousEntitlementId !== null &&
              ownIds.has(e.previousEntitlementId),
          )
        ) {
          throw new AppError(
            'CONFLICT',
            'LEARNER_PERMIT_REPLACEMENT_CONFLICT',
            'A later permit follows this one: correct it instead of voiding it',
          );
        }
        const now = this.clock.now();
        await this.permits.updatePermit(
          actor.tenantId,
          application.id,
          permit.id,
          {
            status: 'VOIDED',
            statusReason: why,
            statusRecordedAt: now,
            statusRecordedByTenantUserId: actor.id,
          },
        );
        for (const e of own) {
          await this.permits.updateEntitlement(
            actor.tenantId,
            application.id,
            e.id,
            {
              isCurrent: false,
              ...(e.status === 'RECORDED'
                ? { status: 'VOIDED', statusRecordedAt: now }
                : {}),
            },
          );
        }
        await this.permits.addEvent({
          ...this.eventBase(actor, application.id, permit.id),
          kind: 'VOIDED',
          notes: why,
        });
        financialReviewRequired =
          (await this.financeRepo.permitFeeRevisionFor(
            actor.tenantId,
            permit.id,
          )) !== null;
        if (financialReviewRequired) {
          await this.audit(
            actor,
            application,
            meta,
            Action.LEARNER_PERMIT_FINANCIAL_REVIEW_REQUIRED,
            {
              permitId: permit.id,
              reason: 'PERMIT_VOIDED',
            },
          );
        }
        return {
          action: Action.LEARNER_PERMIT_VOIDED,
          metadata: {
            permitId: permit.id,
            reason: why,
            classes: own
              .filter((e) => e.isCurrent)
              .map((e) => codeOf(state, e.applicationVehicleClassId)),
          },
        };
      },
    );
    return { ...outcome, financialReviewRequired };
  }

  /** The agreed fee for a subsequent permit, added later. */
  async addFee(
    actor: AuthenticatedTenantUser,
    permitId: string,
    fee: FeeInput,
    meta: RequestMeta,
  ): Promise<CommandOutcome> {
    this.assertFeePermission(actor);
    return this.onPermit(
      actor,
      permitId,
      meta,
      false,
      async (application, permit) => {
        if (!SUBSEQUENT_TYPES.includes(permit.issuanceType)) {
          throw new AppError(
            'CONFLICT',
            'LEARNER_PERMIT_FEE_NOT_APPLICABLE',
            'A learner permit fee applies to replacements, extensions and reissues only',
          );
        }
        if (permit.status === 'VOIDED') throw permitNotInForce(permit);
        await this.applyFee(actor, application, permit.id, fee, meta);
        return null;
      },
      true,
    );
  }

  // -- helpers -----------------------------------------------------------------

  private today(): Date {
    return businessToday(this.clock.now());
  }

  /**
   * A change to one permit: locks its application (open unless
   * `allowClosed`), re-reads the permit, applies the change, audits and
   * re-derives the stage (open applications only). `change` returns null
   * for "nothing to do".
   */
  private async onPermit(
    actor: AuthenticatedTenantUser,
    permitId: string,
    meta: RequestMeta,
    allowClosed: boolean,
    change: (
      application: LockedApplication,
      permit: PermitRecord,
      state: LearnerPermitState,
    ) => Promise<{
      action: TenantAuditAction;
      metadata: Record<string, unknown>;
    } | null>,
    alwaysSync = false,
  ): Promise<CommandOutcome> {
    const found = await this.permits.findPermit(actor.tenantId, permitId);
    if (!found) throw permitNotFound();
    return this.tx.run(async () => {
      const application = await asPermitNotFound(
        this.access.lockWritable(actor, found.applicationId),
      );
      if (!allowClosed) assertOpen(application);
      const state = await this.progress.state(actor.tenantId, application.id);
      const permit = state.permits.find((p) => p.id === permitId)!;
      const audit = await change(application, permit, state);
      if (audit)
        await this.audit(
          actor,
          application,
          meta,
          audit.action,
          audit.metadata,
        );
      if ((audit || alwaysSync) && OPEN_STATUSES.includes(application.status)) {
        await this.progress.sync(actor.tenantId, application.id);
      }
      return { applicationId: application.id, permitId };
    });
  }

  private async onEntitlement(
    actor: AuthenticatedTenantUser,
    entitlementId: string,
    meta: RequestMeta,
    change: (
      application: LockedApplication,
      permit: PermitRecord,
      entitlement: EntitlementRecord,
      state: LearnerPermitState,
    ) => Promise<{
      action: TenantAuditAction;
      metadata: Record<string, unknown>;
    }>,
  ): Promise<CommandOutcome> {
    const found = await this.permits.findEntitlement(
      actor.tenantId,
      entitlementId,
    );
    if (!found) throw entitlementNotFound();
    return this.onPermit(
      actor,
      found.permitId,
      meta,
      false,
      async (application, permit, state) => {
        const entitlement = state.entitlements.find(
          (e) => e.id === entitlementId,
        )!;
        return change(application, permit, entitlement, state);
      },
    );
  }

  /**
   * Runs a recording command, copying and verifying an attached upload
   * first (outside the transaction). A retry detected up front skips the
   * upload; a copy the command didn't use is removed again.
   */
  private async withUpload(
    actor: AuthenticatedTenantUser,
    fileId: string | null,
    replayOf: () => Promise<CommandOutcome | null>,
    run: (
      verified: VerifiedUpload | null,
    ) => Promise<{ outcome: CommandOutcome; used: boolean }>,
  ): Promise<CommandOutcome> {
    if (!fileId) return (await run(null)).outcome;
    const replay = await replayOf();
    if (replay) return replay;
    try {
      return await this.storage.attach(
        actor.tenantId,
        fileId,
        StoredFilePurpose.APPLICATION_DOCUMENT,
        async (verified) => {
          const result = await run(verified);
          // StorageService.attach removes the unused copy on a throw.
          if (!result.used) throw new UnusedUpload(result.outcome);
          return result.outcome;
        },
      );
    } catch (error) {
      if (error instanceof UnusedUpload) return error.outcome;
      throw error;
    }
  }

  /**
   * Classes must be the application's own, still requested and not
   * completed; a class with a current entitlement can only be listed as a
   * superseded one (`predecessors`).
   */
  private assertClasses(
    state: LearnerPermitState,
    values: EntitlementValues[],
    predecessors: Map<string, string> | null,
  ): void {
    for (const v of values) {
      const c = state.classes.find(
        (x) => x.applicationVehicleClassId === v.applicationVehicleClassId,
      );
      if (!c) {
        throw new AppError(
          'BAD_REQUEST',
          'LEARNER_PERMIT_CLASS_NOT_IN_APPLICATION',
          'A selected class is not on this application',
          { applicationVehicleClassId: v.applicationVehicleClassId },
        );
      }
      if (c.status === 'WITHDRAWN') {
        throw new AppError(
          'CONFLICT',
          'LEARNER_PERMIT_CLASS_WITHDRAWN',
          `${c.code} was withdrawn from this application`,
          { vehicleClassCode: c.code },
        );
      }
      if (c.status === 'COMPLETED') {
        throw new AppError(
          'CONFLICT',
          'LEARNER_PERMIT_CLASS_COMPLETED',
          `${c.code} is already completed`,
          { vehicleClassCode: c.code },
        );
      }
      const current = state.entitlements.some(
        (e) =>
          e.isCurrent &&
          e.applicationVehicleClassId === c.applicationVehicleClassId,
      );
      if (current && !predecessors?.has(c.applicationVehicleClassId)) {
        throw duplicateCurrent();
      }
    }
  }

  private async createEntitlements(
    actor: AuthenticatedTenantUser,
    applicationId: string,
    permitId: string,
    values: EntitlementValues[],
    predecessors: Map<string, string>,
  ): Promise<void> {
    for (const v of values) {
      await this.permits.createEntitlement({
        ...v,
        tenantId: actor.tenantId,
        applicationId,
        permitId,
        previousEntitlementId:
          predecessors.get(v.applicationVehicleClassId) ?? null,
        recordedByTenantUserId: actor.id,
      });
    }
  }

  private async supersede(
    actor: AuthenticatedTenantUser,
    applicationId: string,
    entitlement: EntitlementRecord,
    at: Date,
  ): Promise<void> {
    await this.permits.updateEntitlement(
      actor.tenantId,
      applicationId,
      entitlement.id,
      {
        isCurrent: false,
        ...(entitlement.status === 'RECORDED'
          ? { status: 'SUPERSEDED', statusRecordedAt: at }
          : {}),
      },
    );
  }

  /**
   * Normal recording follows a recorded written test pass (on or before the
   * issue date) or an exempt written test. Otherwise the permit can still be
   * recorded (the applicant holds it) with an explicit reason; nothing is
   * fabricated and no stage is resolved.
   */
  private async prerequisite(
    actor: AuthenticatedTenantUser,
    applicationId: string,
    issuedDate: Date,
    reason: string | undefined,
  ): Promise<string | null> {
    const written = await this.writtenTests.state(
      actor.tenantId,
      applicationId,
    );
    const pass = written.progress.effectivePass;
    const satisfied =
      !written.stage ||
      written.applicability === 'EXEMPT' ||
      (pass?.actualExamDate !== null &&
        pass?.actualExamDate !== undefined &&
        pass.actualExamDate <= issuedDate);
    if (satisfied) return null;
    const why = reason?.trim();
    if (!why) {
      throw new AppError(
        'CONFLICT',
        'LEARNER_PERMIT_RECONCILIATION_REQUIRED',
        'No written test pass is recorded before this permit was issued: give a reason to record it anyway',
        {
          writtenTest: {
            applicability: written.applicability,
            summaryCode: written.progress.summaryCode,
            passDate: pass?.actualExamDate
              ? toIsoDate(pass.actualExamDate)
              : null,
          },
        },
      );
    }
    return why;
  }

  private async applyFee(
    actor: AuthenticatedTenantUser,
    application: LockedApplication,
    permitId: string,
    fee: FeeInput,
    meta: RequestMeta,
  ): Promise<void> {
    const amount = parseLkr(fee.amount);
    if (amount <= 0 || amount > MAX_FEE_CENTS) {
      throw new AppError(
        'BAD_REQUEST',
        'INVALID_FEE_AMOUNT',
        amount <= 0 ? 'The fee must be more than zero' : 'The fee is too large',
      );
    }
    if (await this.financeRepo.permitFeeRevisionFor(actor.tenantId, permitId)) {
      throw new AppError(
        'CONFLICT',
        'LEARNER_PERMIT_FEE_ALREADY_RECORDED',
        'A fee is already recorded for this learner permit',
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
      'LEARNER_PERMIT_FEE',
      optional(fee.notes) ?? 'Learner permit fee',
      meta,
      { learnerPermitId: permitId },
    );
  }

  private assertFeePermission(actor: AuthenticatedTenantUser): void {
    if (
      !has(actor, TenantPermission.APPLICATION_PRICE_REVISE) ||
      !has(actor, TenantPermission.APPLICATION_FINANCE_VIEW)
    ) {
      throw new AppError(
        'FORBIDDEN',
        'TENANT_PERMISSION_DENIED',
        'Adding a learner permit fee needs the price revision permission',
      );
    }
  }

  private eventBase(
    actor: AuthenticatedTenantUser,
    applicationId: string,
    permitId: string,
  ) {
    return {
      tenantId: actor.tenantId,
      applicationId,
      permitId,
      actorTenantUserId: actor.id,
    };
  }

  private audit(
    actor: AuthenticatedTenantUser,
    application: LockedApplication,
    meta: RequestMeta,
    action: TenantAuditAction,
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
}

const SUBSEQUENT_ACTION: Record<
  SubsequentPermitInput['issuanceType'],
  TenantAuditAction
> = {
  REPLACEMENT: Action.LEARNER_PERMIT_REPLACED,
  EXTENSION: Action.LEARNER_PERMIT_EXTENDED,
  REISSUE: Action.LEARNER_PERMIT_REISSUED,
};

const MAX_FEE_CENTS = 100_000_000;
const MAX_TOTAL_CENTS = 999_999_999_999;

class UnusedUpload extends Error {
  constructor(readonly outcome: CommandOutcome) {
    super('upload not used');
  }
}

function subjectOf(application: {
  id: string;
  status: LicenceApplicationStatus;
  version: { id: string };
  dmtApplicationDate: Date | null;
}): ReadinessSubject {
  return {
    id: application.id,
    status: application.status,
    versionId: application.version.id,
    dmtApplicationDate: application.dmtApplicationDate,
  };
}

/** The LEARNER_PERMIT stage id when the permit is required. */
function assertRequired(state: LearnerPermitState): string {
  if (!state.stage || state.applicability === 'EXEMPT') {
    throw new AppError(
      'CONFLICT',
      'LEARNER_PERMIT_NOT_APPLICABLE',
      'A learner permit is not required for this application',
    );
  }
  if (state.applicability === 'CONDITIONAL') {
    throw new AppError(
      'CONFLICT',
      'LEARNER_PERMIT_REQUIREMENT_UNRESOLVED',
      'Confirm whether a learner permit is required (Stages) first',
    );
  }
  return state.stage.id;
}

function assertOpen(application: LockedApplication): void {
  if (!OPEN_STATUSES.includes(application.status)) {
    throw new AppError(
      'CONFLICT',
      'APPLICATION_NOT_OPEN',
      `Not possible while the application is ${application.status}`,
      { status: application.status },
    );
  }
}

function entitlementInputOf(e: EntitlementRecord): EntitlementInput {
  return {
    applicationVehicleClassId: e.applicationVehicleClassId,
    entitlementIssuedDate: e.entitlementIssuedDate,
    entitlementExpiryDate: e.entitlementExpiryDate,
    continuity: e.continuity,
    recognisedLearnerSinceDate: e.recognisedLearnerSinceDate,
    continuityReference: e.continuityReference,
    officialRestrictions: e.officialRestrictions,
    notes: e.notes,
  };
}

function sameValues(e: EntitlementRecord, v: EntitlementValues): boolean {
  return (
    sameDate(e.entitlementIssuedDate, v.entitlementIssuedDate) &&
    sameDate(e.entitlementExpiryDate, v.entitlementExpiryDate) &&
    e.continuity === v.continuity &&
    sameDate(e.recognisedLearnerSinceDate, v.recognisedLearnerSinceDate)
  );
}

function sameDate(a: Date | null, b: Date | null): boolean {
  return (a?.getTime() ?? null) === (b?.getTime() ?? null);
}

/** The fields of `next` that differ from `current`. */
function changed<T extends object>(current: object, next: T): Partial<T> {
  const result: Partial<T> = {};
  for (const [key, value] of Object.entries(next)) {
    const before = (current as Record<string, unknown>)[key];
    const same =
      before instanceof Date || value instanceof Date
        ? sameDate(
            (before as Date | null) ?? null,
            (value as Date | null) ?? null,
          )
        : before === value;
    if (!same) (result as Record<string, unknown>)[key] = value;
  }
  return result;
}

function pickKeys(source: object, keys: object): Record<string, unknown> {
  return Object.fromEntries(
    Object.keys(keys).map((k) => [k, (source as Record<string, unknown>)[k]]),
  );
}

function json(values: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(values).map(([k, v]) => [
      k,
      v instanceof Date ? toIsoDate(v) : v,
    ]),
  );
}

function pick<T>(
  input: T | undefined,
  current: T,
  normalize: (value: T) => T,
): T {
  return input === undefined ? current : normalize(input);
}

function classCodes(
  state: LearnerPermitState,
  values: { applicationVehicleClassId: string }[],
): string[] {
  return values.map((v) => codeOf(state, v.applicationVehicleClassId));
}

function codeOf(
  state: LearnerPermitState,
  applicationVehicleClassId: string,
): string {
  return (
    state.classes.find(
      (c) => c.applicationVehicleClassId === applicationVehicleClassId,
    )?.code ?? 'UNKNOWN'
  );
}

function isoOrNull(date: Date | null): string | null {
  return date ? toIsoDate(date) : null;
}

function optional(value: string | null | undefined): string | null {
  return value?.trim() || null;
}

function required(value: string | undefined, message: string): string {
  const trimmed = value?.trim();
  if (!trimmed) throw new AppError('BAD_REQUEST', 'REASON_REQUIRED', message);
  return trimmed;
}

function requestReused(): AppError {
  return new AppError(
    'CONFLICT',
    'REQUEST_ID_REUSED',
    'This request id was already used for a different request',
  );
}

function concurrent(version: number): AppError {
  return new AppError(
    'CONFLICT',
    'CONCURRENT_MODIFICATION',
    'The permit changed meanwhile: reload it',
    { version },
  );
}

function permitNotInForce(permit: PermitRecord): AppError {
  return new AppError(
    'CONFLICT',
    'LEARNER_PERMIT_NOT_IN_FORCE',
    `Not possible on a ${permit.status.toLowerCase()} permit`,
    { status: permit.status },
  );
}

export function permitNotFound(): AppError {
  return new AppError(
    'NOT_FOUND',
    'LEARNER_PERMIT_NOT_FOUND',
    'Learner permit not found',
  );
}

function entitlementNotFound(): AppError {
  return new AppError(
    'NOT_FOUND',
    'LEARNER_PERMIT_ENTITLEMENT_NOT_FOUND',
    'Learner permit entitlement not found',
  );
}

/** An inaccessible application looks like a missing permit (no probing). */
async function asPermitNotFound<T>(lookup: Promise<T>): Promise<T> {
  try {
    return await lookup;
  } catch (error) {
    if (error instanceof AppError && error.code === 'APPLICATION_NOT_FOUND') {
      throw permitNotFound();
    }
    throw error;
  }
}
