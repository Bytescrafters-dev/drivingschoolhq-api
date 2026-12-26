import { LearnerPermitProgressService } from '../learner-permits/learner-permit-progress.service.js';
import { PracticalProgressService } from '../practical-training/practical-progress.service.js';
import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../common/clock/clock.js';
import type { RequestMeta } from '../../common/http/request-meta.js';
import { businessToday } from '../../common/time/calendar-date.js';
import {
  ApplicationStageType,
  type ApplicationVehicleClassStatus,
  type StageApplicability,
} from '../../generated/prisma/enums.js';
import { VehicleClassCatalogService } from '../../reference-data/vehicle-classes/vehicle-class-catalog.service.js';
import { TenantAuditAction } from '../../tenant/audit/common/tenant-audit-action.js';
import type { AuthenticatedTenantUser } from '../../tenant/auth/interfaces/authenticated-tenant-user.js';
import { ApplicationAccess } from '../applications/application-access.service.js';
import {
  LICENCE_APPLICATION_REPOSITORY,
  type LicenceApplicationRepository,
  OPEN_STATUSES,
} from '../applications/interfaces/licence-application.repository.js';
import { PracticalApplicationsService } from '../practical-training/practical-applications.service.js';
import {
  APPLICATION_STAGE_REPOSITORY,
  type ApplicationStageRepository,
  type StageRow,
} from '../stages/interfaces/application-stage.repository.js';
import { effectiveApplicability } from '../stages/stage-rules.js';
import {
  applicationTestSummary,
  type ClassTestProgress,
  classTestProgress,
  type PracticalTestApplicationSummary,
} from './domain/practical-test-progress.js';
import {
  type AttemptRow,
  PRACTICAL_TEST_REPOSITORY,
  type PracticalTestRepository,
} from './interfaces/practical-test.repository.js';

export interface PracticalTestClassState {
  class: {
    id: string;
    vehicleClassId: string;
    code: string;
    status: ApplicationVehicleClassStatus;
  };
  /** The class's PRACTICAL_TEST stage (null: not part of its type). */
  stage: StageRow | null;
  applicability: StageApplicability | null;
  attempts: AttemptRow[];
  progress: ClassTestProgress;
}

export interface PracticalTestState {
  /** Every class ever requested (withdrawn ones keep their history). */
  classes: PracticalTestClassState[];
  summary: PracticalTestApplicationSummary;
}

/** The effective result of one class (the Chunk 16 handoff). */
export interface ClassTestResult {
  applicationVehicleClassId: string;
  vehicleClassCode: string;
  applicability: StageApplicability | null;
  passed: boolean;
  passAttemptId: string | null;
  actualTestDate: Date | null;
  reviewRequired: boolean;
}

/** Practical tests may run: the stage applies to the class. */
export function tests(applicability: StageApplicability | null): boolean {
  return applicability === 'REQUIRED' || applicability === 'OPTIONAL';
}

/**
 * Practical test progress per requested class, from its attempts. The only
 * writer of each class's PRACTICAL_TEST stage progress and of its COMPLETED
 * status (an effective pass); the application's overall position is derived,
 * never stored, and never completes the application. Lean reads: runs inside
 * the transaction of any attempt change.
 */
@Injectable()
export class PracticalTestProgressService {
  constructor(
    @Inject(PRACTICAL_TEST_REPOSITORY)
    private readonly testsRepo: PracticalTestRepository,
    @Inject(APPLICATION_STAGE_REPOSITORY)
    private readonly stages: ApplicationStageRepository,
    @Inject(LICENCE_APPLICATION_REPOSITORY)
    private readonly applications: LicenceApplicationRepository,
    private readonly catalog: VehicleClassCatalogService,
    private readonly training: PracticalApplicationsService,
    private readonly permits: LearnerPermitProgressService,
    private readonly trainingProgress: PracticalProgressService,
    private readonly access: ApplicationAccess,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async state(
    tenantId: string,
    applicationId: string,
  ): Promise<PracticalTestState> {
    const catalogue = await this.catalog.list();
    const rows = await this.applications.listVehicleClasses(
      tenantId,
      applicationId,
    );
    const stages = (await this.stages.list(tenantId, applicationId)).filter(
      (s) => s.stageType === ApplicationStageType.PRACTICAL_TEST,
    );
    const attempts = await this.testsRepo.listFor(tenantId, applicationId);
    const withdrawn = await this.testsRepo.lastWithdrawals(
      tenantId,
      applicationId,
    );
    const today = businessToday(this.clock.now());
    const classes = catalogue.flatMap((vc) =>
      rows
        .filter((r) => r.vehicleClassId === vc.id)
        .map((r): PracticalTestClassState => {
          const stage =
            stages.find((s) => s.applicationVehicleClassId === r.id) ?? null;
          const own = attempts.filter(
            (a) => a.applicationVehicleClassId === r.id,
          );
          return {
            class: {
              id: r.id,
              vehicleClassId: vc.id,
              code: vc.code,
              status: r.status,
            },
            stage,
            applicability: stage ? effectiveApplicability(stage) : null,
            attempts: own,
            progress: classTestProgress(
              own,
              withdrawn.get(r.id) ?? null,
              today,
            ),
          };
        }),
    );
    return {
      classes,
      summary: applicationTestSummary(
        classes.map((c) => ({
          classStatus: c.class.status,
          applicability: c.applicability,
          progress: c.progress,
        })),
      ),
    };
  }

  /**
   * Brings the open application's classes up to date (caller's transaction,
   * application locked): each applicable class's stage progress, and its
   * COMPLETED status with an effective pass. A class passing ends its
   * upcoming practical training bookings; one losing its pass (correction or
   * review) becomes ACTIVE again, its cancelled bookings aren't restored.
   */
  async sync(
    actor: AuthenticatedTenantUser,
    application: { id: string; branchId: string; status: string },
    meta: RequestMeta,
  ): Promise<PracticalTestState> {
    let state = await this.state(actor.tenantId, application.id);
    if (!OPEN_STATUSES.includes(application.status as never)) return state;
    const completed: string[] = [];
    const reopened: string[] = [];
    for (const c of state.classes) {
      if (c.class.status === 'WITHDRAWN') continue;
      const passed = c.progress.effectivePass !== null;
      if (passed && c.class.status === 'ACTIVE') completed.push(c.class.id);
      if (!passed && c.class.status === 'COMPLETED') reopened.push(c.class.id);
    }
    for (const id of completed) {
      await this.applications.setVehicleClassCompletion(
        actor.tenantId,
        application.id,
        id,
        true,
      );
    }
    for (const id of reopened) {
      await this.applications.setVehicleClassCompletion(
        actor.tenantId,
        application.id,
        id,
        false,
      );
    }
    if (completed.length > 0) {
      await this.training.onClassesCompleted(
        actor,
        application,
        completed,
        meta,
      );
    }
    for (const [ids, action] of [
      [completed, TenantAuditAction.PRACTICAL_TEST_CLASS_COMPLETED],
      [reopened, TenantAuditAction.PRACTICAL_TEST_CLASS_REOPENED],
    ] as const) {
      if (ids.length === 0) continue;
      await this.access.record(
        actor,
        application.branchId,
        application.id,
        meta,
        {
          action,
          metadata: {
            applicationVehicleClassIds: ids,
            vehicleClassCodes: state.classes
              .filter((c) => ids.includes(c.class.id))
              .map((c) => c.class.code),
          },
        },
      );
    }
    if (completed.length > 0 || reopened.length > 0) {
      // Other stages read the class status (permit coverage, training).
      await this.permits.sync(actor.tenantId, application.id);
      await this.trainingProgress.sync(actor.tenantId, application.id);
      state = await this.state(actor.tenantId, application.id);
    }
    for (const c of state.classes) {
      if (
        c.class.status === 'WITHDRAWN' ||
        !c.stage ||
        !tests(c.applicability)
      ) {
        continue;
      }
      await this.stages.setStageProgress(
        actor.tenantId,
        application.id,
        c.stage.id,
        c.progress.progressStatus,
      );
    }
    return state;
  }

  // -- the Chunk 16 handoff (licence issuance) --------------------------------

  async getClassResult(
    tenantId: string,
    applicationId: string,
    applicationVehicleClassId: string,
  ): Promise<ClassTestResult | null> {
    const state = await this.state(tenantId, applicationId);
    const c = state.classes.find(
      (x) => x.class.id === applicationVehicleClassId,
    );
    // A withdrawn class has no result to hand over (re-adding needs a new pass).
    return c && c.class.status !== 'WITHDRAWN' ? resultOf(c) : null;
  }

  async getApplicationSummary(
    tenantId: string,
    applicationId: string,
  ): Promise<PracticalTestApplicationSummary & { classes: ClassTestResult[] }> {
    const state = await this.state(tenantId, applicationId);
    return {
      ...state.summary,
      classes: state.classes
        .filter((c) => c.class.status !== 'WITHDRAWN')
        .map(resultOf),
    };
  }

  /** Whether the practical test prerequisite of licence issuance is met. */
  async evaluatePracticalTestPrerequisite(
    tenantId: string,
    applicationId: string,
  ): Promise<{ met: boolean; summary: PracticalTestApplicationSummary }> {
    const { summary } = await this.state(tenantId, applicationId);
    return { met: summary.prerequisiteMet, summary };
  }

  /** Whether any class has a pass or an open appointment (stage determination). */
  async hasRecords(
    tenantId: string,
    applicationId: string,
    applicationVehicleClassId: string,
  ): Promise<boolean> {
    const state = await this.state(tenantId, applicationId);
    const c = state.classes.find(
      (x) => x.class.id === applicationVehicleClassId,
    );
    return Boolean(
      c &&
      (c.progress.effectivePass ||
        c.progress.passUnderReview ||
        c.progress.unresolved),
    );
  }
}

function resultOf(c: PracticalTestClassState): ClassTestResult {
  const pass = c.progress.effectivePass;
  return {
    applicationVehicleClassId: c.class.id,
    vehicleClassCode: c.class.code,
    applicability: c.applicability,
    passed: pass !== null,
    passAttemptId: pass?.id ?? null,
    actualTestDate: pass?.actualTestDate ?? null,
    reviewRequired: c.progress.passUnderReview !== null,
  };
}
