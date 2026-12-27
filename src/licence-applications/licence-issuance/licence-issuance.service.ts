import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../common/clock/clock.js';
import { AppError } from '../../common/errors/app-error.js';
import type { RequestMeta } from '../../common/http/request-meta.js';
import { businessToday, toIsoDate } from '../../common/time/calendar-date.js';
import {
  ApplicationStageType,
  StoredFilePurpose,
} from '../../generated/prisma/enums.js';
import { TransactionManager } from '../../prisma/transaction-manager.js';
import type { SignedUrl } from '../../storage/interfaces/object-storage.js';
import {
  StorageService,
  type VerifiedUpload,
} from '../../storage/storage.service.js';
import { TenantAuditAction } from '../../tenant/audit/common/tenant-audit-action.js';
import type { AuthenticatedTenantUser } from '../../tenant/auth/interfaces/authenticated-tenant-user.js';
import { TenantPermission } from '../../tenant/permissions/tenant-permission.js';
import {
  ApplicationAccess,
  assertTenantPermission,
} from '../applications/application-access.service.js';
import {
  type LockedApplication,
  OPEN_STATUSES,
} from '../applications/interfaces/licence-application.repository.js';
import {
  PracticalTestProgressService,
  type PracticalTestState,
} from '../practical-tests/practical-test-progress.service.js';
import {
  APPLICATION_STAGE_REPOSITORY,
  type ApplicationStageRepository,
} from '../stages/interfaces/application-stage.repository.js';
import { effectiveApplicability } from '../stages/stage-rules.js';
import {
  assertCoverage,
  assertIssuanceDates,
  assertNoIssuanceBlockers,
  type IssuanceBlocker,
  type IssuanceClassFact,
  issuanceBlockers,
} from './domain/issuance-rules.js';
import {
  type EntitlementFact,
  type IssuanceRow,
  type IssuanceView,
  LICENCE_ISSUANCE_REPOSITORY,
  type LicenceIssuanceRepository,
} from './interfaces/licence-issuance.repository.js';

export interface IssuanceClassInput {
  applicationVehicleClassId: string;
  /** The endorsed permit entitlement (default: the class's current one). */
  learnerPermitEntitlementId?: string | null;
  endorsedDate?: Date | null;
}

export interface RecordIssuanceInput {
  requestId?: string | null;
  /** The user affirms the DMT actually endorsed the permit. */
  confirmedEndorsedLearnerPermit: boolean;
  issuedDate: Date;
  expiryDate?: Date | null;
  officialReference?: string | null;
  notes?: string | null;
  classes: IssuanceClassInput[];
  fileId?: string | null;
}

export interface CorrectIssuanceInput {
  expectedVersion: number;
  reason: string;
  issuedDate?: Date;
  expiryDate?: Date | null;
  officialReference?: string | null;
  notes?: string | null;
  classes?: IssuanceClassInput[];
}

export interface IssuanceOverview {
  applicationStatus: string;
  current: IssuanceView | null;
  history: IssuanceView[];
  classes: IssuanceClassFact[];
  blockers: IssuanceBlocker[];
  stageApplicable: boolean;
}

/**
 * The DMT-endorsed learner permit (temporary licence) as evidence: an
 * official event the school records, independent of money owed; never a
 * credential and never the application's completion. The LICENCE_ISSUANCE
 * stage follows it (COMPLETED while recorded). Lean reads, safe inside the
 * completion transaction.
 */
@Injectable()
export class LicenceIssuanceService {
  constructor(
    @Inject(LICENCE_ISSUANCE_REPOSITORY)
    private readonly issuances: LicenceIssuanceRepository,
    @Inject(APPLICATION_STAGE_REPOSITORY)
    private readonly stages: ApplicationStageRepository,
    private readonly practicalTests: PracticalTestProgressService,
    private readonly access: ApplicationAccess,
    private readonly storage: StorageService,
    private readonly tx: TransactionManager,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  // -- reads ------------------------------------------------------------------

  async overview(
    actor: AuthenticatedTenantUser,
    applicationId: string,
  ): Promise<IssuanceOverview> {
    const application = await this.access.readable(actor, applicationId);
    const [views, classes, stage] = [
      await this.issuances.views(actor.tenantId, applicationId),
      await this.classFacts(actor.tenantId, applicationId),
      await this.stage(actor.tenantId, applicationId),
    ];
    return {
      applicationStatus: application.status,
      current: views.find((v) => v.status === 'RECORDED') ?? null,
      history: views,
      classes,
      blockers: issuanceBlockers(classes),
      stageApplicable: stage !== null,
    };
  }

  /** The effective issuance of an application (null: none recorded). */
  recorded(
    tenantId: string,
    applicationId: string,
  ): Promise<IssuanceRow | null> {
    return this.issuances.findRecorded(tenantId, applicationId);
  }

  /** The requested classes as the practical test module sees them. */
  async classFacts(
    tenantId: string,
    applicationId: string,
    state?: PracticalTestState,
  ): Promise<IssuanceClassFact[]> {
    const s =
      state ?? (await this.practicalTests.state(tenantId, applicationId));
    return s.classes.map((c) => ({
      applicationVehicleClassId: c.class.id,
      vehicleClassCode: c.class.code,
      classStatus: c.class.status,
      testApplicability: c.stage ? c.applicability : null,
      effectivePass: c.progress.effectivePass
        ? {
            attemptId: c.progress.effectivePass.id,
            actualTestDate: c.progress.effectivePass.actualTestDate,
          }
        : null,
      passUnderReview: c.progress.passUnderReview !== null,
    }));
  }

  async fileUrl(
    actor: AuthenticatedTenantUser,
    issuanceId: string,
    meta: RequestMeta,
  ): Promise<SignedUrl> {
    const row = await this.issuances.find(actor.tenantId, issuanceId);
    if (!row) throw issuanceNotFound();
    const application = await asIssuanceNotFound(
      this.access.readable(actor, row.applicationId),
    );
    if (!row.fileId) {
      throw new AppError(
        'NOT_FOUND',
        'LICENCE_ISSUANCE_FILE_NOT_FOUND',
        'No copy is attached to this issuance record',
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
        action: TenantAuditAction.LICENCE_ISSUANCE_FILE_VIEWED,
        metadata: { issuanceId, fileId: row.fileId },
      },
    );
    return url;
  }

  // -- commands -----------------------------------------------------------------

  /** Records the DMT endorsement (money owed doesn't matter here). */
  async record(
    actor: AuthenticatedTenantUser,
    applicationId: string,
    input: RecordIssuanceInput,
    meta: RequestMeta,
  ): Promise<{ issuanceId: string; applicationId: string }> {
    return this.withUpload(
      actor,
      input.fileId ?? null,
      async () => {
        const replay = await this.replayOf(actor, applicationId, input);
        return replay ? { issuanceId: replay, applicationId } : null;
      },
      (verified) =>
        this.tx.run(async () => {
          const application = await this.access.lockWritable(
            actor,
            applicationId,
          );
          const result = await this.recordWithin(
            actor,
            application,
            input,
            verified,
            meta,
          );
          return {
            outcome: { issuanceId: result.issuanceId, applicationId },
            used: result.created,
          };
        }),
    );
  }

  /**
   * A retry of an earlier recording (same request id, still recorded):
   * detected before any upload is copied. Null: not a retry.
   */
  async replayOf(
    actor: AuthenticatedTenantUser,
    applicationId: string,
    input: RecordIssuanceInput,
  ): Promise<string | null> {
    if (!input.requestId) return null;
    const previous = await this.issuances.findByRequest(
      actor.tenantId,
      input.requestId,
    );
    if (!previous) return null;
    assertReplayable(previous, applicationId);
    return previous.id;
  }

  /**
   * The shared evidence use case (caller's transaction, application locked):
   * also used by "Mark licence issued & complete" carrying the evidence.
   * Returns the effective issuance id (an identical retry returns the same)
   * and whether this call created it (so an attached upload was used).
   */
  async recordWithin(
    actor: AuthenticatedTenantUser,
    application: LockedApplication,
    input: RecordIssuanceInput,
    verifiedFileId: VerifiedUpload | null,
    meta: RequestMeta,
  ): Promise<{ issuanceId: string; created: boolean }> {
    assertTenantPermission(
      actor,
      TenantPermission.LICENCE_ISSUANCE_RECORD,
      'You cannot record licence issuance evidence',
    );
    if (input.requestId) {
      const previous = await this.issuances.findByRequest(
        actor.tenantId,
        input.requestId,
      );
      if (previous) {
        assertReplayable(previous, application.id);
        return { issuanceId: previous.id, created: false };
      }
    }
    if (application.status !== 'ACTIVE') {
      throw new AppError(
        'CONFLICT',
        'APPLICATION_NOT_ACTIVE',
        'Licence issuance can only be recorded for an active application',
        { status: application.status },
      );
    }
    if (input.confirmedEndorsedLearnerPermit !== true) {
      throw new AppError(
        'BAD_REQUEST',
        'OFFICIAL_ENDORSEMENT_NOT_CONFIRMED',
        'Confirm that the DMT actually endorsed the learner permit',
      );
    }
    const stage = await this.stage(actor.tenantId, application.id);
    if (!stage) {
      throw new AppError(
        'CONFLICT',
        'LICENCE_ISSUANCE_NOT_APPLICABLE',
        'This application has no licence issuance stage',
      );
    }
    const classes = await this.classFacts(actor.tenantId, application.id);
    const existing = await this.issuances.findRecorded(
      actor.tenantId,
      application.id,
    );
    const resolved = await this.resolveClasses(
      actor.tenantId,
      application.id,
      input.classes,
      classes,
    );
    const facts = {
      issuedDate: input.issuedDate,
      expiryDate: input.expiryDate ?? null,
      officialReference: text(input.officialReference),
      notes: text(input.notes),
    };
    if (existing) {
      if (sameEvidence(existing, facts, resolved)) {
        return { issuanceId: existing.id, created: false };
      }
      throw new AppError(
        'CONFLICT',
        'ISSUANCE_ALREADY_CONFIRMED_REVIEW_REQUIRED',
        'Different issuance evidence is already recorded: correct or void it instead',
        { issuanceId: existing.id },
      );
    }
    assertNoIssuanceBlockers(issuanceBlockers(classes));
    assertCoverage(
      resolved.map((c) => c.applicationVehicleClassId),
      classes,
    );
    assertIssuanceDates(
      facts.issuedDate,
      facts.expiryDate,
      resolved,
      this.today(),
    );
    const now = this.clock.now();
    const fileId = verifiedFileId
      ? (await this.storage.markAvailable(actor.tenantId, verifiedFileId)).id
      : null;
    const issuanceId = await this.issuances.create({
      tenantId: actor.tenantId,
      applicationId: application.id,
      applicationStageId: stage.id,
      ...facts,
      fileId,
      clientRequestId: input.requestId ?? null,
      confirmedByTenantUserId: actor.id,
      confirmedAt: now,
      classes: resolved.map((c) => ({
        applicationVehicleClassId: c.applicationVehicleClassId,
        vehicleClassCode: c.vehicleClassCode,
        practicalTestAttemptId: c.practicalTestAttemptId,
        learnerPermitEntitlementId: c.learnerPermitEntitlementId,
        endorsedDate: c.endorsedDate,
      })),
    });
    await this.issuances.addEvent({
      ...this.eventBase(actor, application.id, issuanceId),
      kind: 'RECORDED',
      fileId,
      next: {
        issuedDate: toIsoDate(facts.issuedDate),
        expiryDate: facts.expiryDate ? toIsoDate(facts.expiryDate) : null,
        classCodes: resolved.map((c) => c.vehicleClassCode),
        hasCopy: fileId !== null,
      },
    });
    await this.syncStage(actor.tenantId, application.id, true);
    await this.access.record(
      actor,
      application.branchId,
      application.id,
      meta,
      {
        action: TenantAuditAction.LICENCE_ISSUANCE_RECORDED,
        metadata: {
          issuanceId,
          issuedDate: toIsoDate(facts.issuedDate),
          classCodes: resolved.map((c) => c.vehicleClassCode),
          hasCopy: fileId !== null,
        },
      },
    );
    return { issuanceId, created: true };
  }

  /** Attaches / replaces the optional scan (history kept in the events). */
  async attachDocument(
    actor: AuthenticatedTenantUser,
    issuanceId: string,
    fileId: string,
    meta: RequestMeta,
  ): Promise<{ issuanceId: string; applicationId: string }> {
    return this.withUpload(actor, fileId, nothingToReplay, (verified) =>
      this.tx.run(async () => {
        const { application, issuance } = await this.lock(actor, issuanceId);
        assertRecorded(issuance);
        this.assertMayChange(actor, application);
        const file = await this.storage.markAvailable(
          actor.tenantId,
          verified!,
        );
        await this.change(application, issuance, { fileId: file.id });
        await this.issuances.addEvent({
          ...this.eventBase(actor, application.id, issuanceId),
          kind: 'DOCUMENT_ATTACHED',
          fileId: file.id,
          previous: { hasCopy: issuance.fileId !== null },
          next: { hasCopy: true },
        });
        await this.access.record(
          actor,
          application.branchId,
          application.id,
          meta,
          {
            action: TenantAuditAction.LICENCE_ISSUANCE_DOCUMENT_UPDATED,
            metadata: {
              issuanceId,
              fileId: file.id,
              replacedFileId: issuance.fileId,
            },
          },
        );
        return {
          outcome: { issuanceId, applicationId: application.id },
          used: true,
        };
      }),
    );
  }

  /**
   * Corrects the recorded facts (dates, reference, notes, per-class source
   * evidence). Coverage itself never changes here: void and re-record while
   * open. Allowed after completion: it never reopens the case or touches the
   * closure snapshot, and is flagged for review in the audit.
   */
  async correct(
    actor: AuthenticatedTenantUser,
    issuanceId: string,
    input: CorrectIssuanceInput,
    meta: RequestMeta,
  ): Promise<{ issuanceId: string; applicationId: string }> {
    const reason = required(input.reason);
    return this.tx.run(async () => {
      const { application, issuance } = await this.lock(actor, issuanceId);
      assertRecorded(issuance);
      if (issuance.version !== input.expectedVersion) throw stale(issuance);
      const classes = await this.classFacts(actor.tenantId, application.id);
      const resolved = input.classes
        ? await this.resolveClasses(
            actor.tenantId,
            application.id,
            input.classes,
            classes,
            issuance,
          )
        : null;
      if (resolved) {
        const before = issuance.classes.map((c) => c.applicationVehicleClassId);
        const after = resolved.map((c) => c.applicationVehicleClassId);
        if (
          before.length !== after.length ||
          before.some((id) => !after.includes(id))
        ) {
          throw new AppError(
            'CONFLICT',
            'ISSUANCE_CLASS_COVERAGE_MISMATCH',
            'Corrections keep the issued classes: void the record and record the endorsement again',
          );
        }
      }
      const next = {
        issuedDate: input.issuedDate ?? issuance.issuedDate,
        expiryDate:
          input.expiryDate !== undefined
            ? input.expiryDate
            : issuance.expiryDate,
        officialReference:
          input.officialReference !== undefined
            ? text(input.officialReference)
            : issuance.officialReference,
        notes: input.notes !== undefined ? text(input.notes) : issuance.notes,
      };
      const classDates =
        resolved ??
        issuance.classes.map((c) => ({
          vehicleClassCode: c.vehicleClassCode,
          endorsedDate: c.endorsedDate,
          passDate:
            classes.find(
              (f) =>
                f.applicationVehicleClassId === c.applicationVehicleClassId,
            )?.effectivePass?.actualTestDate ?? null,
        }));
      assertIssuanceDates(
        next.issuedDate,
        next.expiryDate,
        classDates,
        this.today(),
      );
      const previous: Record<string, unknown> = {};
      const changed: Record<string, unknown> = {};
      const change: Record<string, unknown> = {};
      for (const key of [
        'issuedDate',
        'expiryDate',
        'officialReference',
        'notes',
      ] as const) {
        const a = issuance[key];
        const b = next[key];
        const same =
          a instanceof Date || b instanceof Date
            ? (a as Date | null)?.getTime() === (b as Date | null)?.getTime()
            : a === b;
        if (same) continue;
        previous[key] = a instanceof Date ? toIsoDate(a) : a;
        changed[key] = b instanceof Date ? toIsoDate(b) : b;
        change[key] = b;
      }
      const classChanges: Record<string, unknown>[] = [];
      for (const c of resolved ?? []) {
        const row = issuance.classes.find(
          (r) => r.applicationVehicleClassId === c.applicationVehicleClassId,
        )!;
        const delta: {
          learnerPermitEntitlementId?: string | null;
          endorsedDate?: Date | null;
        } = {};
        if (row.learnerPermitEntitlementId !== c.learnerPermitEntitlementId) {
          delta.learnerPermitEntitlementId = c.learnerPermitEntitlementId;
        }
        if (row.endorsedDate?.getTime() !== c.endorsedDate?.getTime()) {
          delta.endorsedDate = c.endorsedDate;
        }
        if (Object.keys(delta).length === 0) continue;
        await this.issuances.updateClass(
          actor.tenantId,
          application.id,
          row.id,
          delta,
        );
        classChanges.push({
          vehicleClassCode: c.vehicleClassCode,
          previous: {
            learnerPermitEntitlementId: row.learnerPermitEntitlementId,
            endorsedDate: row.endorsedDate ? toIsoDate(row.endorsedDate) : null,
          },
          next: {
            learnerPermitEntitlementId: c.learnerPermitEntitlementId,
            endorsedDate: c.endorsedDate ? toIsoDate(c.endorsedDate) : null,
          },
        });
      }
      if (Object.keys(change).length === 0 && classChanges.length === 0) {
        return { issuanceId, applicationId: application.id };
      }
      const now = this.clock.now();
      await this.change(application, issuance, {
        ...change,
        lastCorrectedAt: now,
        lastCorrectedByTenantUserId: actor.id,
      });
      if (classChanges.length > 0) {
        previous.classes = classChanges.map((c) => ({
          vehicleClassCode: c.vehicleClassCode,
          ...(c.previous as object),
        }));
        changed.classes = classChanges.map((c) => ({
          vehicleClassCode: c.vehicleClassCode,
          ...(c.next as object),
        }));
      }
      await this.issuances.addEvent({
        ...this.eventBase(actor, application.id, issuanceId),
        kind: 'CORRECTED',
        notes: reason,
        previous,
        next: changed,
      });
      const finalized = !OPEN_STATUSES.includes(application.status);
      await this.access.record(
        actor,
        application.branchId,
        application.id,
        meta,
        {
          action: TenantAuditAction.LICENCE_ISSUANCE_CORRECTED,
          metadata: {
            issuanceId,
            reason,
            fields: Object.keys(changed),
            // After closure: the snapshot stands; downstream records to review.
            ...(finalized
              ? { applicationFinalized: true, reviewRequired: true }
              : {}),
          },
        },
      );
      return { issuanceId, applicationId: application.id };
    });
  }

  /**
   * Entered in error (open applications only): the record stays as history,
   * the stage is pending again and the endorsement can be recorded anew. A
   * completed case keeps its evidence (correct it instead).
   */
  async void(
    actor: AuthenticatedTenantUser,
    issuanceId: string,
    input: { expectedVersion: number; reason: string },
    meta: RequestMeta,
  ): Promise<{ issuanceId: string; applicationId: string }> {
    const reason = required(input.reason);
    return this.tx.run(async () => {
      const { application, issuance } = await this.lock(actor, issuanceId);
      assertRecorded(issuance);
      if (!OPEN_STATUSES.includes(application.status)) {
        throw new AppError(
          'CONFLICT',
          'APPLICATION_ALREADY_FINALIZED',
          'The application is closed: correct the issuance evidence instead',
          { status: application.status },
        );
      }
      if (issuance.version !== input.expectedVersion) throw stale(issuance);
      await this.change(application, issuance, {
        status: 'VOIDED',
        voidedAt: this.clock.now(),
        voidedByTenantUserId: actor.id,
        voidReason: reason,
      });
      await this.issuances.addEvent({
        ...this.eventBase(actor, application.id, issuanceId),
        kind: 'VOIDED',
        notes: reason,
      });
      await this.syncStage(actor.tenantId, application.id, false);
      await this.access.record(
        actor,
        application.branchId,
        application.id,
        meta,
        {
          action: TenantAuditAction.LICENCE_ISSUANCE_VOIDED,
          metadata: { issuanceId, reason },
        },
      );
      return { issuanceId, applicationId: application.id };
    });
  }

  // -- guards for other modules ------------------------------------------------

  /**
   * Refuses changes that would contradict recorded issuance evidence (class
   * amendments; practical test corrections / reviews of an issued class).
   * `classIds` null: any class.
   */
  async assertNotIssued(
    tenantId: string,
    applicationId: string,
    classIds: string[] | null,
  ): Promise<void> {
    const recorded = await this.issuances.findRecorded(tenantId, applicationId);
    if (!recorded) return;
    if (
      classIds !== null &&
      !recorded.classes.some((c) =>
        classIds.includes(c.applicationVehicleClassId),
      )
    ) {
      return;
    }
    throw new AppError(
      'CONFLICT',
      'LICENCE_ISSUANCE_RECORDED',
      'The DMT endorsement is recorded for this application: correct or void the issuance evidence first',
      { issuanceId: recorded.id },
    );
  }

  // -- helpers -----------------------------------------------------------------

  private async stage(tenantId: string, applicationId: string) {
    const stage =
      (await this.stages.list(tenantId, applicationId)).find(
        (s) => s.stageType === ApplicationStageType.LICENCE_ISSUANCE,
      ) ?? null;
    return stage && effectiveApplicability(stage) !== 'EXEMPT' ? stage : null;
  }

  /** The stage follows the evidence (only while it's required). */
  private async syncStage(
    tenantId: string,
    applicationId: string,
    recorded: boolean,
  ): Promise<void> {
    const stage = await this.stage(tenantId, applicationId);
    if (!stage || effectiveApplicability(stage) !== 'REQUIRED') return;
    await this.stages.setProgress(
      tenantId,
      applicationId,
      ApplicationStageType.LICENCE_ISSUANCE,
      recorded ? 'COMPLETED' : 'PENDING',
    );
  }

  /** Validates the listed classes and their source evidence (same application). */
  private async resolveClasses(
    tenantId: string,
    applicationId: string,
    input: IssuanceClassInput[],
    classes: IssuanceClassFact[],
    existing?: IssuanceRow,
  ) {
    const entitlements = await this.issuances.entitlements(
      tenantId,
      applicationId,
    );
    return input.map((c) => {
      const fact = classes.find(
        (f) => f.applicationVehicleClassId === c.applicationVehicleClassId,
      );
      if (!fact) {
        throw new AppError(
          'BAD_REQUEST',
          'LICENCE_ISSUANCE_CLASS_NOT_IN_APPLICATION',
          'A listed class is not part of this application',
          { applicationVehicleClassId: c.applicationVehicleClassId },
        );
      }
      const previous = existing?.classes.find(
        (r) => r.applicationVehicleClassId === c.applicationVehicleClassId,
      );
      const entitlementId =
        c.learnerPermitEntitlementId !== undefined
          ? c.learnerPermitEntitlementId
          : previous
            ? previous.learnerPermitEntitlementId
            : (currentEntitlement(entitlements, fact)?.id ?? null);
      const unchanged =
        previous !== undefined &&
        entitlementId === previous.learnerPermitEntitlementId;
      if (entitlementId && !unchanged) {
        const e = entitlements.find((x) => x.id === entitlementId);
        if (
          !e ||
          e.applicationVehicleClassId !== c.applicationVehicleClassId ||
          e.status === 'VOIDED'
        ) {
          throw new AppError(
            'BAD_REQUEST',
            'LICENCE_ISSUANCE_SOURCE_INVALID',
            `The learner permit entitlement does not belong to class ${fact.vehicleClassCode} of this application`,
          );
        }
      }
      return {
        applicationVehicleClassId: c.applicationVehicleClassId,
        vehicleClassCode: fact.vehicleClassCode,
        practicalTestAttemptId:
          previous?.practicalTestAttemptId ??
          fact.effectivePass?.attemptId ??
          null,
        learnerPermitEntitlementId: entitlementId,
        endorsedDate:
          c.endorsedDate !== undefined
            ? c.endorsedDate
            : (previous?.endorsedDate ?? null),
        passDate: fact.effectivePass?.actualTestDate ?? null,
      };
    });
  }

  private async lock(
    actor: AuthenticatedTenantUser,
    issuanceId: string,
  ): Promise<{ application: LockedApplication; issuance: IssuanceRow }> {
    const found = await this.issuances.find(actor.tenantId, issuanceId);
    if (!found) throw issuanceNotFound();
    const application = await asIssuanceNotFound(
      this.access.lockWritable(actor, found.applicationId),
    );
    const issuance = await this.issuances.find(actor.tenantId, issuanceId);
    return { application, issuance: issuance! };
  }

  /** Closed applications: only issuance correctors may still change evidence. */
  private assertMayChange(
    actor: AuthenticatedTenantUser,
    application: LockedApplication,
  ): void {
    if (OPEN_STATUSES.includes(application.status)) return;
    assertTenantPermission(
      actor,
      TenantPermission.LICENCE_ISSUANCE_CORRECT,
      'The application is closed: only issuance corrections are possible',
    );
  }

  private async change(
    application: LockedApplication,
    issuance: IssuanceRow,
    change: Parameters<LicenceIssuanceRepository['update']>[3],
  ): Promise<void> {
    const ok = await this.issuances.update(
      application.tenantId,
      application.id,
      issuance.id,
      change,
      issuance.version,
    );
    if (!ok) throw stale(issuance);
  }

  /**
   * Runs a command with an optional upload: a retry detected up front skips
   * the upload; otherwise the upload is verified and copied (outside any
   * transaction) and a copy the command didn't use is removed again.
   */
  async withUpload<T>(
    actor: AuthenticatedTenantUser,
    fileId: string | null,
    replayOf: () => Promise<T | null>,
    run: (
      verified: VerifiedUpload | null,
    ) => Promise<{ outcome: T; used: boolean }>,
  ): Promise<T> {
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
          // StorageService.attach removes the unused copy on a throw (the
          // command's transaction has already committed).
          if (!result.used) throw new UnusedUpload(result.outcome);
          return result.outcome;
        },
      );
    } catch (error) {
      if (error instanceof UnusedUpload) return error.outcome as T;
      throw error;
    }
  }

  private eventBase(
    actor: AuthenticatedTenantUser,
    applicationId: string,
    issuanceId: string,
  ) {
    return {
      tenantId: actor.tenantId,
      applicationId,
      issuanceId,
      actorTenantUserId: actor.id,
    };
  }

  private today(): Date {
    return businessToday(this.clock.now());
  }
}

function currentEntitlement(
  entitlements: EntitlementFact[],
  fact: IssuanceClassFact,
): EntitlementFact | undefined {
  return entitlements.find(
    (e) =>
      e.applicationVehicleClassId === fact.applicationVehicleClassId &&
      e.isCurrent &&
      e.status === 'RECORDED',
  );
}

function sameEvidence(
  existing: IssuanceRow,
  facts: {
    issuedDate: Date;
    expiryDate: Date | null;
    officialReference: string | null;
    notes: string | null;
  },
  classes: {
    applicationVehicleClassId: string;
    learnerPermitEntitlementId: string | null;
    endorsedDate: Date | null;
  }[],
): boolean {
  const day = (d: Date | null) => (d ? toIsoDate(d) : null);
  if (
    day(existing.issuedDate) !== day(facts.issuedDate) ||
    day(existing.expiryDate) !== day(facts.expiryDate) ||
    existing.officialReference !== facts.officialReference ||
    existing.notes !== facts.notes ||
    existing.classes.length !== classes.length
  ) {
    return false;
  }
  return classes.every((c) => {
    const row = existing.classes.find(
      (r) => r.applicationVehicleClassId === c.applicationVehicleClassId,
    );
    return (
      row !== undefined &&
      row.learnerPermitEntitlementId === c.learnerPermitEntitlementId &&
      day(row.endorsedDate) === day(c.endorsedDate)
    );
  });
}

const nothingToReplay = () => Promise.resolve(null);

class UnusedUpload extends Error {
  constructor(readonly outcome: unknown) {
    super('Upload not used');
  }
}

/** A request id replays only its own application's still-recorded evidence. */
function assertReplayable(previous: IssuanceRow, applicationId: string): void {
  if (previous.applicationId !== applicationId) throw requestReused();
  if (previous.status !== 'RECORDED') {
    throw new AppError(
      'CONFLICT',
      'LICENCE_ISSUANCE_VOIDED',
      'The issuance recorded with this request was voided: record it again with a new request',
      { issuanceId: previous.id },
    );
  }
}

function assertRecorded(issuance: IssuanceRow): void {
  if (issuance.status !== 'RECORDED') {
    throw new AppError(
      'CONFLICT',
      'LICENCE_ISSUANCE_VOIDED',
      'This issuance record was voided',
    );
  }
}

function stale(issuance: IssuanceRow): AppError {
  return new AppError(
    'CONFLICT',
    'LICENCE_ISSUANCE_STALE_REVISION',
    'The issuance record changed meanwhile: reload it',
    { version: issuance.version },
  );
}

function requestReused(): AppError {
  return new AppError(
    'CONFLICT',
    'REQUEST_ID_REUSED',
    'This request id was already used for a different request',
  );
}

export function issuanceNotFound(): AppError {
  return new AppError(
    'NOT_FOUND',
    'LICENCE_ISSUANCE_NOT_FOUND',
    'Licence issuance record not found',
  );
}

async function asIssuanceNotFound<T>(lookup: Promise<T>): Promise<T> {
  try {
    return await lookup;
  } catch (error) {
    if (error instanceof AppError && error.code === 'APPLICATION_NOT_FOUND') {
      throw issuanceNotFound();
    }
    throw error;
  }
}

function text(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

function required(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new AppError('BAD_REQUEST', 'REASON_REQUIRED', 'Give a reason');
  }
  return trimmed;
}
