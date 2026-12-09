import { Inject, Injectable } from '@nestjs/common';
import {
  ApplicationStageType,
  ApplicationVehicleClassStatus,
} from '../../generated/prisma/enums.js';
import { RegulatoryConfigReader } from '../../platform/regulatory/regulatory-config-reader.service.js';
import { VehicleClassCatalogService } from '../../reference-data/vehicle-classes/vehicle-class-catalog.service.js';
import {
  LICENCE_APPLICATION_REPOSITORY,
  type LicenceApplicationRepository,
} from '../applications/interfaces/licence-application.repository.js';
import {
  APPLICATION_FINANCE_REPOSITORY,
  type ApplicationFinanceRepository,
} from '../finances/interfaces/application-finance.repository.js';
import {
  APPLICATION_STAGE_REPOSITORY,
  type ApplicationStageRepository,
} from '../stages/interfaces/application-stage.repository.js';
import {
  type ActiveClass,
  type AssessmentFact,
  type ClassCoverage,
  currentCoverage,
} from './domain/medical-coverage.js';
import {
  type MedicalProgress,
  medicalProgress,
} from './domain/medical-progress.js';
import { effectiveApplicability } from '../stages/stage-rules.js';
import {
  type MedicalStageSummary,
  medicalStageSummary,
} from './domain/medical-summary.js';
import {
  MEDICAL_ASSESSMENT_REPOSITORY,
  type MedicalAssessmentRepository,
} from './interfaces/medical-assessment.repository.js';

/** An application's derived medical position (no stored medical status). */
export interface MedicalState {
  assessments: AssessmentFact[];
  coverage: ClassCoverage[];
  progress: MedicalProgress;
}

/**
 * Derives the medical position from the records and keeps the
 * MEDICAL_ASSESSMENT stage's progress in step with it. Lean single-table
 * reads only, so it runs inside the transaction of any change that affects
 * it (medical writes, class amendments).
 */
@Injectable()
export class MedicalProgressService {
  constructor(
    @Inject(MEDICAL_ASSESSMENT_REPOSITORY)
    private readonly medical: MedicalAssessmentRepository,
    @Inject(LICENCE_APPLICATION_REPOSITORY)
    private readonly applications: LicenceApplicationRepository,
    @Inject(APPLICATION_STAGE_REPOSITORY)
    private readonly stages: ApplicationStageRepository,
    private readonly classes: VehicleClassCatalogService,
    private readonly config: RegulatoryConfigReader,
    @Inject(APPLICATION_FINANCE_REPOSITORY)
    private readonly finances: ApplicationFinanceRepository,
  ) {}

  /**
   * The compact summary for the stage list and the medical overview, or
   * null when the application's type has no medical stage. Reads the pinned
   * configuration: call outside transactions.
   */
  async summary(
    tenantId: string,
    applicationId: string,
    versionId: string,
    known?: MedicalState,
  ): Promise<MedicalStageSummary | null> {
    const stage = (await this.stages.list(tenantId, applicationId)).find(
      (s) => s.stageType === ApplicationStageType.MEDICAL_ASSESSMENT,
    );
    if (!stage) return null;
    const version = await this.config.publishedVersion(versionId);
    const rule = version?.eligibilityRules.find(
      (r) => r.ruleType === 'MAXIMUM_MEDICAL_CERTIFICATE_AGE',
    );
    const months = (rule?.parameters as { months?: number } | null)?.months;
    return medicalStageSummary(
      known ?? (await this.state(tenantId, applicationId)),
      effectiveApplicability(stage),
      typeof months === 'number' ? months : null,
    );
  }

  async state(tenantId: string, applicationId: string): Promise<MedicalState> {
    const assessments = await this.medical.listFacts(tenantId, applicationId);
    const coverage = currentCoverage(
      await this.activeClasses(tenantId, applicationId),
      assessments,
    );
    return {
      assessments,
      coverage,
      progress: medicalProgress(coverage, assessments),
    };
  }

  /** Recomputes and stores the stage progress (inside the caller's transaction). */
  async sync(tenantId: string, applicationId: string): Promise<MedicalState> {
    const state = await this.state(tenantId, applicationId);
    await this.stages.setProgress(
      tenantId,
      applicationId,
      ApplicationStageType.MEDICAL_ASSESSMENT,
      state.progress.progressStatus,
    );
    return state;
  }

  /** Classes still on the application, in catalogue order. */
  async activeClasses(
    tenantId: string,
    applicationId: string,
  ): Promise<ActiveClass[]> {
    const catalogue = await this.classes.list();
    const rows = await this.applications.listVehicleClasses(
      tenantId,
      applicationId,
    );
    const added = await this.finances.classAdditions(tenantId, applicationId);
    return catalogue.flatMap((vc) =>
      rows
        .filter(
          (r) =>
            r.vehicleClassId === vc.id &&
            r.status !== ApplicationVehicleClassStatus.WITHDRAWN,
        )
        .map((r) => ({
          id: r.id,
          vehicleClassId: vc.id,
          code: vc.code,
          activeSince: added.get(r.id) ?? null,
        })),
    );
  }
}
