import type {
  ApplicationStageType,
  ApplicationVehicleClassStatus,
  StageApplicability,
  StageDeterminationKind,
  StageProgressStatus,
} from '../../../generated/prisma/enums.js';
import type { PersonRef } from '../../applications/interfaces/licence-application.repository.js';

export const APPLICATION_STAGE_REPOSITORY = Symbol(
  'APPLICATION_STAGE_REPOSITORY',
);

export interface NewStage {
  stageRequirementId: string;
  stageType: ApplicationStageType;
  applicationVehicleClassId: string | null;
  configuredApplicability: StageApplicability;
}

/** Lean row (transaction-safe). */
export interface StageRow {
  id: string;
  stageRequirementId: string;
  stageType: ApplicationStageType;
  applicationVehicleClassId: string | null;
  configuredApplicability: StageApplicability;
  resolvedApplicability: StageApplicability | null;
  determinationNotes: string | null;
}

export interface StageResolution {
  resolvedApplicability: StageApplicability;
  byTenantUserId: string;
  at: Date;
  notes: string;
}

export interface StageView {
  id: string;
  stageRequirementId: string;
  stageType: ApplicationStageType;
  configuredApplicability: StageApplicability;
  resolvedApplicability: StageApplicability | null;
  progressStatus: StageProgressStatus;
  applicationVehicleClass: {
    id: string;
    status: ApplicationVehicleClassStatus;
    vehicleClass: { id: string; code: string; name: string; sortOrder: number };
  } | null;
  determinedBy: PersonRef | null;
  determinedAt: Date | null;
  determinationNotes: string | null;
  determinations: {
    id: string;
    kind: StageDeterminationKind;
    resolvedApplicability: StageApplicability | null;
    notes: string;
    actor: PersonRef;
    createdAt: Date;
  }[];
}

/**
 * An application's stages and their determination history (append-only).
 * Scoped by tenant and application; callers check access and hold the
 * application lock for writes.
 */
export interface ApplicationStageRepository {
  /** Inserts missing stages; existing (application, requirement[, class]) rows are kept. */
  createMissing(
    tenantId: string,
    applicationId: string,
    stages: NewStage[],
  ): Promise<void>;
  list(tenantId: string, applicationId: string): Promise<StageRow[]>;
  /** null resets the stage to unresolved. */
  setResolution(
    tenantId: string,
    applicationId: string,
    stageId: string,
    resolution: StageResolution | null,
  ): Promise<void>;
  /**
   * Sets the progress of the application's stages of one type (derived by
   * the module that owns that stage, e.g. medical). Returns rows changed.
   */
  setProgress(
    tenantId: string,
    applicationId: string,
    stageType: ApplicationStageType,
    progressStatus: StageProgressStatus,
  ): Promise<number>;
  /** The same for one stage (class-specific progress, e.g. practical training). */
  setStageProgress(
    tenantId: string,
    applicationId: string,
    stageId: string,
    progressStatus: StageProgressStatus,
  ): Promise<void>;
  addDetermination(input: {
    tenantId: string;
    applicationId: string;
    stageId: string;
    kind: StageDeterminationKind;
    resolvedApplicability: StageApplicability | null;
    notes: string;
    actorTenantUserId: string;
  }): Promise<void>;
  /** Several relations: call outside transactions. */
  listViews(tenantId: string, applicationId: string): Promise<StageView[]>;
}
