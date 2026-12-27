import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../common/clock/clock.js';
import { AppError } from '../../common/errors/app-error.js';
import type { RequestMeta } from '../../common/http/request-meta.js';
import {
  ApplicationStageType,
  ApplicationVehicleClassStatus,
  StageApplicability,
  StageDeterminationKind,
} from '../../generated/prisma/enums.js';
import type { PublishedConfiguration } from '../../platform/regulatory/published-configuration.js';
import { TransactionManager } from '../../prisma/transaction-manager.js';
import { TenantAuditAction } from '../../tenant/audit/common/tenant-audit-action.js';
import type { AuthenticatedTenantUser } from '../../tenant/auth/interfaces/authenticated-tenant-user.js';
import {
  ApplicationAccess,
  assertStatus,
} from '../applications/application-access.service.js';
import {
  LICENCE_APPLICATION_REPOSITORY,
  type LicenceApplicationRepository,
  type LockedApplication,
  OPEN_STATUSES,
} from '../applications/interfaces/licence-application.repository.js';
import {
  APPLICATION_STAGE_REPOSITORY,
  type ApplicationStageRepository,
  type StageRow,
  type StageView,
} from './interfaces/application-stage.repository.js';
import type { MedicalStageSummary } from '../medical/domain/medical-summary.js';
import { MedicalProgressService } from '../medical/medical-progress.service.js';
import { TheoryApplicationsService } from '../theory-training/theory-applications.service.js';
import {
  type WrittenTestState,
  WrittenTestProgressService,
} from '../written-tests/written-test-progress.service.js';
import {
  type TheoryState,
  TheoryProgressService,
} from '../theory-training/theory-progress.service.js';
import {
  type LearnerPermitSummary,
  LearnerPermitProgressService,
} from '../learner-permits/learner-permit-progress.service.js';
import {
  PracticalProgressService,
  type PracticalState,
} from '../practical-training/practical-progress.service.js';
import {
  PracticalTestProgressService,
  type PracticalTestState,
} from '../practical-tests/practical-test-progress.service.js';
import {
  type IssuanceRow,
  LICENCE_ISSUANCE_REPOSITORY,
  type LicenceIssuanceRepository,
} from '../licence-issuance/interfaces/licence-issuance.repository.js';
import { plannedStages, theoryFollowing } from './stage-rules.js';

/** An application's stages, with derived summaries for implemented stages. */
export interface StageListing {
  stages: StageView[];
  medical: MedicalStageSummary | null;
  theory: TheoryState | null;
  writtenTest: WrittenTestState | null;
  learnerPermit: LearnerPermitSummary | null;
  practical: PracticalState | null;
  practicalTest: PracticalTestState | null;
  /** The recorded DMT endorsement (null: none). */
  licenceIssuance: IssuanceRow | null;
}

export interface StageDeterminationInput {
  applicability: 'REQUIRED' | 'EXEMPT';
  notes: string;
}

const CLASSES_CHANGED =
  'The requested classes changed: confirm this stage again for the new combination.';

export const EXISTING_LICENCE_CHANGED =
  'The existing licence details changed: confirm this stage again.';

/**
 * Stage instances of an application (Chunk 9D). Applicability comes from the
 * pinned version; staff determine CONDITIONAL official stages (with notes and
 * history). A fixed REQUIRED stage can never be overridden, and nothing here
 * changes progress: later modules (medical, training, tests) own that.
 */
@Injectable()
export class ApplicationStagesService {
  constructor(
    @Inject(APPLICATION_STAGE_REPOSITORY)
    private readonly stages: ApplicationStageRepository,
    @Inject(LICENCE_APPLICATION_REPOSITORY)
    private readonly applications: LicenceApplicationRepository,
    private readonly access: ApplicationAccess,
    private readonly medical: MedicalProgressService,
    private readonly theoryProgress: TheoryProgressService,
    private readonly theory: TheoryApplicationsService,
    private readonly writtenTests: WrittenTestProgressService,
    private readonly learnerPermits: LearnerPermitProgressService,
    private readonly practical: PracticalProgressService,
    private readonly practicalTests: PracticalTestProgressService,
    @Inject(LICENCE_ISSUANCE_REPOSITORY)
    private readonly issuances: LicenceIssuanceRepository,
    private readonly tx: TransactionManager,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async list(
    actor: AuthenticatedTenantUser,
    id: string,
  ): Promise<StageListing> {
    const application = await this.access.readable(actor, id);
    return this.listing(actor.tenantId, id, application.version.id);
  }

  /** Creates the stages a new application needs (caller's transaction). */
  async generate(
    tenantId: string,
    applicationId: string,
    version: PublishedConfiguration,
  ): Promise<void> {
    const classes = await this.applications.listVehicleClasses(
      tenantId,
      applicationId,
    );
    await this.stages.createMissing(
      tenantId,
      applicationId,
      plannedStages(
        version,
        classes.map((c) => c.id),
      ),
    );
  }

  /**
   * After a class amendment (caller's transaction, application locked): adds
   * stages for added classes (withdrawn classes keep theirs) and sends
   * determined shared CONDITIONAL stages back to unresolved, since they were
   * confirmed for another class combination.
   */
  async reconcileAfterClassChange(
    actor: AuthenticatedTenantUser,
    application: LockedApplication,
    version: PublishedConfiguration,
  ): Promise<number> {
    const classes = await this.applications.listVehicleClasses(
      actor.tenantId,
      application.id,
    );
    await this.stages.createMissing(
      actor.tenantId,
      application.id,
      plannedStages(
        version,
        classes
          .filter((c) => c.status !== ApplicationVehicleClassStatus.WITHDRAWN)
          .map((c) => c.id),
      ),
    );
    return this.resetSharedConditionals(actor, application.id, CLASSES_CHANGED);
  }

  /**
   * Sends determined shared CONDITIONAL stages back to unresolved when facts
   * they were confirmed on change (classes, the existing licence). History
   * keeps the earlier decision. Caller holds the application lock.
   */
  async resetSharedConditionals(
    actor: AuthenticatedTenantUser,
    applicationId: string,
    note: string,
  ): Promise<number> {
    // A passed written test is application-level: class changes keep it
    // (and the theory training that follows it) confirmed.
    const passed = await this.writtenTests.hasPass(
      actor.tenantId,
      applicationId,
    );
    const reset = (
      await this.stages.list(actor.tenantId, applicationId)
    ).filter(
      (s) =>
        s.applicationVehicleClassId === null &&
        s.configuredApplicability === StageApplicability.CONDITIONAL &&
        s.resolvedApplicability !== null &&
        !(
          passed &&
          (s.stageType === ApplicationStageType.WRITTEN_TEST ||
            s.stageType === ApplicationStageType.THEORY_TRAINING)
        ),
    );
    for (const stage of reset) {
      await this.stages.setResolution(
        actor.tenantId,
        applicationId,
        stage.id,
        null,
      );
      await this.stages.addDetermination({
        tenantId: actor.tenantId,
        applicationId,
        stageId: stage.id,
        kind: StageDeterminationKind.RESET,
        resolvedApplicability: null,
        notes: note,
        actorTenantUserId: actor.id,
      });
    }
    return reset.length;
  }

  /**
   * Records how a CONDITIONAL stage was confirmed with the DMT. Determining
   * the written test also sets written-test training (offered / not needed).
   */
  async determine(
    actor: AuthenticatedTenantUser,
    id: string,
    stageId: string,
    input: StageDeterminationInput,
    meta: RequestMeta,
  ): Promise<StageListing> {
    const notes = input.notes.trim();
    if (!notes) {
      throw new AppError(
        'BAD_REQUEST',
        'REASON_REQUIRED',
        'Record how the requirement was confirmed',
      );
    }
    const versionId = await this.tx.run(async () => {
      const application = await this.access.lockWritable(actor, id);
      assertStatus(application, OPEN_STATUSES);
      const all = await this.stages.list(actor.tenantId, id);
      const stage = all.find((s) => s.id === stageId);
      if (!stage) {
        throw new AppError(
          'NOT_FOUND',
          'APPLICATION_STAGE_NOT_FOUND',
          'Stage not found on this application',
        );
      }
      if (stage.configuredApplicability !== StageApplicability.CONDITIONAL) {
        throw new AppError(
          'CONFLICT',
          'STAGE_NOT_CONDITIONAL',
          'Only stages waiting for DMT confirmation can be determined',
        );
      }
      if (stage.applicationVehicleClassId) {
        const row = (
          await this.applications.listVehicleClasses(actor.tenantId, id)
        ).find((c) => c.id === stage.applicationVehicleClassId);
        if (row?.status === ApplicationVehicleClassStatus.WITHDRAWN) {
          throw new AppError(
            'CONFLICT',
            'STAGE_CLASS_WITHDRAWN',
            'This stage belongs to a withdrawn class',
          );
        }
      }
      if (stage.stageType === ApplicationStageType.THEORY_TRAINING) {
        throw new AppError(
          'CONFLICT',
          'STAGE_FOLLOWS_WRITTEN_TEST',
          'Written test training follows the written test: determine the written test instead',
        );
      }
      if (
        stage.resolvedApplicability === input.applicability &&
        stage.determinationNotes === notes
      ) {
        return application.applicationTypeVersionId;
      }
      if (
        stage.stageType === ApplicationStageType.WRITTEN_TEST &&
        input.applicability === StageApplicability.EXEMPT
      ) {
        // Recorded exams say otherwise: resolve them first.
        const written = await this.writtenTests.state(actor.tenantId, id);
        if (written.progress.effectivePass || written.progress.unresolved) {
          throw new AppError(
            'CONFLICT',
            'WRITTEN_TEST_HAS_RECORDS',
            'This application has a written test pass or an open appointment',
          );
        }
      }
      if (
        stage.stageType === ApplicationStageType.LEARNER_PERMIT &&
        input.applicability === StageApplicability.EXEMPT &&
        (await this.learnerPermits.hasCurrent(actor.tenantId, id))
      ) {
        // Recorded permits say otherwise: correct or void them first.
        throw new AppError(
          'CONFLICT',
          'LEARNER_PERMIT_HAS_RECORDS',
          'This application has recorded learner permits',
        );
      }
      if (
        stage.stageType === ApplicationStageType.PRACTICAL_TEST &&
        input.applicability === StageApplicability.EXEMPT &&
        stage.applicationVehicleClassId &&
        (await this.practicalTests.hasRecords(
          actor.tenantId,
          id,
          stage.applicationVehicleClassId,
        ))
      ) {
        // A recorded pass or an open appointment says otherwise.
        throw new AppError(
          'CONFLICT',
          'PRACTICAL_TEST_HAS_RECORDS',
          'This class has a practical test pass or an open appointment',
        );
      }
      const now = this.clock.now();
      await this.resolve(actor, id, stage, {
        applicability: input.applicability,
        kind: StageDeterminationKind.CONFIRMED,
        notes,
        at: now,
      });
      let theory: StageApplicability | null = null;
      if (stage.stageType === ApplicationStageType.WRITTEN_TEST) {
        const linked = all.find(
          (s) =>
            s.stageType === ApplicationStageType.THEORY_TRAINING &&
            s.configuredApplicability === StageApplicability.CONDITIONAL,
        );
        if (linked) {
          theory = theoryFollowing(input.applicability);
          await this.resolve(actor, id, linked, {
            applicability: theory,
            kind: StageDeterminationKind.FOLLOWED_WRITTEN_TEST,
            notes: `Follows the written test (${input.applicability.toLowerCase()}).`,
            at: now,
          });
        }
      }
      await this.access.record(actor, application.branchId, id, meta, {
        action: TenantAuditAction.LICENCE_APPLICATION_STAGE_DETERMINED,
        metadata: {
          stageId,
          stageType: stage.stageType,
          from: stage.resolvedApplicability,
          to: input.applicability,
          notes,
          ...(theory ? { theoryTraining: theory } : {}),
        },
      });
      // Theory training follows a determined written test: if it is no
      // longer needed, its outstanding bookings are cancelled.
      await this.theory.onApplicabilityChanged(actor, application, meta);
      // The written test's stage progress follows its (now known)
      // applicability.
      await this.writtenTests.sync(actor.tenantId, id);
      await this.learnerPermits.sync(actor.tenantId, id);
      await this.practicalTests.sync(actor, application, meta);
      return application.applicationTypeVersionId;
    });
    return this.listing(actor.tenantId, id, versionId);
  }

  /** The stages plus the medical stage's derived summary (outside transactions). */
  private async listing(
    tenantId: string,
    id: string,
    versionId: string,
  ): Promise<StageListing> {
    return {
      stages: await this.stages.listViews(tenantId, id),
      medical: await this.medical.summary(tenantId, id, versionId),
      theory: await this.theoryProgress.state(tenantId, id),
      writtenTest: await this.writtenTests.state(tenantId, id),
      learnerPermit: await this.learnerPermits.summary(tenantId, id),
      practical: await this.practical.state(tenantId, id),
      practicalTest: await this.practicalTests.state(tenantId, id),
      licenceIssuance: await this.issuances.findRecorded(tenantId, id),
    };
  }

  private async resolve(
    actor: AuthenticatedTenantUser,
    applicationId: string,
    stage: StageRow,
    change: {
      applicability: StageApplicability;
      kind: StageDeterminationKind;
      notes: string;
      at: Date;
    },
  ): Promise<void> {
    await this.stages.setResolution(actor.tenantId, applicationId, stage.id, {
      resolvedApplicability: change.applicability,
      byTenantUserId: actor.id,
      at: change.at,
      notes: change.notes,
    });
    await this.stages.addDetermination({
      tenantId: actor.tenantId,
      applicationId,
      stageId: stage.id,
      kind: change.kind,
      resolvedApplicability: change.applicability,
      notes: change.notes,
      actorTenantUserId: actor.id,
    });
  }
}
