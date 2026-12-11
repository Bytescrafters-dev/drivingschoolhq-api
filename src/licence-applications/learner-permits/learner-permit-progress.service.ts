import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../common/clock/clock.js';
import { businessToday } from '../../common/time/calendar-date.js';
import {
  ApplicationStageType,
  type StageApplicability,
} from '../../generated/prisma/enums.js';
import { VehicleClassCatalogService } from '../../reference-data/vehicle-classes/vehicle-class-catalog.service.js';
import {
  LICENCE_APPLICATION_REPOSITORY,
  type LicenceApplicationRepository,
} from '../applications/interfaces/licence-application.repository.js';
import type { PermitEntitlementFact } from '../eligibility/domain/evaluators.js';
import {
  APPLICATION_STAGE_REPOSITORY,
  type ApplicationStageRepository,
  type StageRow,
} from '../stages/interfaces/application-stage.repository.js';
import { effectiveApplicability } from '../stages/stage-rules.js';
import {
  type ClassCoverageRow,
  type CoverageClass,
  type EntitlementRecord,
  type LearnerPermitProgress,
  type PermitRecord,
  classCoverage,
  permitProgress,
} from './domain/permit-coverage.js';
import type { PermitValidity } from './domain/permit-validity.js';
import {
  LEARNER_PERMIT_REPOSITORY,
  type LearnerPermitRepository,
} from './interfaces/learner-permit.repository.js';

export interface LearnerPermitState {
  stage: StageRow | null;
  applicability: StageApplicability | null;
  evaluatedForDate: Date;
  classes: CoverageClass[];
  permits: PermitRecord[];
  entitlements: EntitlementRecord[];
  rows: ClassCoverageRow[];
  progress: LearnerPermitProgress;
}

export type LearnerPermitSummaryCode =
  | 'NOT_RECORDED'
  | 'PARTIALLY_COVERED'
  | 'COVERED'
  | 'NOT_REQUIRED'
  | 'PENDING_CONFIRMATION';

/** The compact per-application summary (stage list, overview). */
export interface LearnerPermitSummary extends LearnerPermitProgress {
  applicability: StageApplicability | null;
  summaryCode: LearnerPermitSummaryCode;
  evaluatedForDate: Date;
  classes: {
    applicationVehicleClassId: string;
    vehicleClassCode: string;
    coverage: ClassCoverageRow['coverage'];
    validity: PermitValidity | null;
    permitId: string | null;
    entitlementId: string | null;
    effectiveFrom: Date | null;
    effectiveUntil: Date | null;
  }[];
}

/**
 * An application's learner permit position (Chunk 13) and the
 * LEARNER_PERMIT stage progress kept in step (its only writer). Lean reads:
 * runs inside the transaction of any permit or class change. Validity is
 * evaluated for the requested date (default: today in Asia/Colombo).
 */
@Injectable()
export class LearnerPermitProgressService {
  constructor(
    @Inject(LEARNER_PERMIT_REPOSITORY)
    private readonly permits: LearnerPermitRepository,
    @Inject(LICENCE_APPLICATION_REPOSITORY)
    private readonly applications: LicenceApplicationRepository,
    @Inject(APPLICATION_STAGE_REPOSITORY)
    private readonly stages: ApplicationStageRepository,
    private readonly catalogue: VehicleClassCatalogService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  today(): Date {
    return businessToday(this.clock.now());
  }

  async state(
    tenantId: string,
    applicationId: string,
    date?: Date,
  ): Promise<LearnerPermitState> {
    const evaluatedForDate = date ?? this.today();
    const stage =
      (await this.stages.list(tenantId, applicationId)).find(
        (s) => s.stageType === ApplicationStageType.LEARNER_PERMIT,
      ) ?? null;
    const classes = await this.classes(tenantId, applicationId);
    const permits = await this.permits.listPermits(tenantId, applicationId);
    const entitlements = await this.permits.listEntitlements(
      tenantId,
      applicationId,
    );
    const rows = classCoverage(
      classes,
      permits,
      entitlements,
      evaluatedForDate,
      businessToday,
    );
    return {
      stage,
      applicability: stage ? effectiveApplicability(stage) : null,
      evaluatedForDate,
      classes,
      permits,
      entitlements,
      rows,
      progress: permitProgress(rows),
    };
  }

  /**
   * Recomputes and stores the stage progress (caller's transaction), only
   * while the permit is required: an exempt or unconfirmed stage never gets
   * a progress invented from records.
   */
  async sync(
    tenantId: string,
    applicationId: string,
  ): Promise<LearnerPermitState> {
    const state = await this.state(tenantId, applicationId);
    if (state.stage && state.applicability === 'REQUIRED') {
      await this.stages.setProgress(
        tenantId,
        applicationId,
        ApplicationStageType.LEARNER_PERMIT,
        state.progress.progressStatus,
      );
    }
    return state;
  }

  /** Null when the application's type has no learner permit stage. */
  async summary(
    tenantId: string,
    applicationId: string,
    known?: LearnerPermitState,
  ): Promise<LearnerPermitSummary | null> {
    const state = known ?? (await this.state(tenantId, applicationId));
    if (!state.stage) return null;
    return summaryOf(state);
  }

  /** Whether any class has a current (designated) entitlement. */
  async hasCurrent(tenantId: string, applicationId: string): Promise<boolean> {
    return (await this.permits.listEntitlements(tenantId, applicationId)).some(
      (e) => e.isCurrent,
    );
  }

  /**
   * Eligibility facts: the usable current entitlement per requested class
   * (keyed by vehicle class id). Invalidated, re-added-unconfirmed or
   * missing coverage gives null (never assumed).
   */
  async eligibilityFacts(
    tenantId: string,
    applicationId: string,
  ): Promise<Map<string, PermitEntitlementFact | null>> {
    const state = await this.state(tenantId, applicationId);
    return new Map(
      state.rows.map((row) => [
        row.class.vehicleClassId,
        row.coverage === 'COVERED' && row.entitlement && row.validity
          ? {
              recognisedSince: row.entitlement.recognisedLearnerSinceDate,
              effectiveFrom: row.validity.effectiveFrom,
              effectiveUntil: row.validity.effectiveUntil,
              permitIssuedDate: row.permit!.issuedDate,
              permitExpiryDate: row.permit!.expiryDate,
            }
          : null,
      ]),
    );
  }

  /** Every class row (withdrawn included), in catalogue order, with codes. */
  private async classes(
    tenantId: string,
    applicationId: string,
  ): Promise<CoverageClass[]> {
    const catalogue = await this.catalogue.list();
    const rows = await this.applications.listVehicleClasses(
      tenantId,
      applicationId,
    );
    const withdrawn = await this.permits.lastWithdrawals(
      tenantId,
      applicationId,
    );
    return catalogue.flatMap((vc) =>
      rows
        .filter((r) => r.vehicleClassId === vc.id)
        .map((r) => ({
          applicationVehicleClassId: r.id,
          vehicleClassId: vc.id,
          code: vc.code,
          status: r.status,
          lastWithdrawnAt: withdrawn.get(r.id) ?? null,
        })),
    );
  }
}

export function summaryOf(state: LearnerPermitState): LearnerPermitSummary {
  const applicability = state.applicability;
  const p = state.progress;
  const summaryCode: LearnerPermitSummaryCode =
    applicability === 'EXEMPT'
      ? 'NOT_REQUIRED'
      : applicability === 'CONDITIONAL'
        ? 'PENDING_CONFIRMATION'
        : p.coveredClassCount === 0
          ? 'NOT_RECORDED'
          : p.coveredClassCount < p.requiredClassCount
            ? 'PARTIALLY_COVERED'
            : 'COVERED';
  return {
    ...p,
    applicability,
    summaryCode,
    evaluatedForDate: state.evaluatedForDate,
    classes: state.rows.map((r) => ({
      applicationVehicleClassId: r.class.applicationVehicleClassId,
      vehicleClassCode: r.class.code,
      coverage: r.coverage,
      validity: r.validity?.validity ?? null,
      permitId: r.permit?.id ?? null,
      entitlementId: r.entitlement?.id ?? null,
      effectiveFrom: r.validity?.effectiveFrom ?? null,
      effectiveUntil: r.validity?.effectiveUntil ?? null,
    })),
  };
}
