import { Injectable } from '@nestjs/common';
import type {
  ApplicationStageType,
  StageProgressStatus,
} from '../../../generated/prisma/enums.js';
import { TransactionManager } from '../../../prisma/transaction-manager.js';
import type {
  ApplicationStageRepository,
  NewStage,
  StageResolution,
  StageRow,
  StageView,
} from '../interfaces/application-stage.repository.js';

const PERSON = { select: { id: true, fullName: true } } as const;

@Injectable()
export class PrismaApplicationStageRepository implements ApplicationStageRepository {
  constructor(private readonly tx: TransactionManager) {}

  async createMissing(
    tenantId: string,
    applicationId: string,
    stages: NewStage[],
  ): Promise<void> {
    if (stages.length === 0) return;
    // ON CONFLICT DO NOTHING: the partial unique indexes keep one stage per
    // (application, requirement[, class]); a reactivated class keeps its rows.
    await this.tx.client.applicationStage.createMany({
      data: stages.map((stage) => ({ ...stage, tenantId, applicationId })),
      skipDuplicates: true,
    });
  }

  list(tenantId: string, applicationId: string): Promise<StageRow[]> {
    return this.tx.client.applicationStage.findMany({
      where: { tenantId, applicationId },
      select: {
        id: true,
        stageRequirementId: true,
        stageType: true,
        applicationVehicleClassId: true,
        configuredApplicability: true,
        resolvedApplicability: true,
        determinationNotes: true,
      },
    });
  }

  async setProgress(
    tenantId: string,
    applicationId: string,
    stageType: ApplicationStageType,
    progressStatus: StageProgressStatus,
  ): Promise<number> {
    const { count } = await this.tx.client.applicationStage.updateMany({
      where: {
        tenantId,
        applicationId,
        stageType,
        progressStatus: { not: progressStatus },
      },
      data: { progressStatus },
    });
    return count;
  }

  async setStageProgress(
    tenantId: string,
    applicationId: string,
    stageId: string,
    progressStatus: StageProgressStatus,
  ): Promise<void> {
    await this.tx.client.applicationStage.updateMany({
      where: {
        tenantId,
        applicationId,
        id: stageId,
        progressStatus: { not: progressStatus },
      },
      data: { progressStatus },
    });
  }

  async setResolution(
    tenantId: string,
    applicationId: string,
    stageId: string,
    resolution: StageResolution | null,
  ): Promise<void> {
    await this.tx.client.applicationStage.update({
      where: {
        tenantId_applicationId_id: { tenantId, applicationId, id: stageId },
      },
      data: resolution
        ? {
            resolvedApplicability: resolution.resolvedApplicability,
            determinedByTenantUserId: resolution.byTenantUserId,
            determinedAt: resolution.at,
            determinationNotes: resolution.notes,
          }
        : {
            resolvedApplicability: null,
            determinedByTenantUserId: null,
            determinedAt: null,
            determinationNotes: null,
          },
      select: { id: true },
    });
  }

  async addDetermination(input: {
    tenantId: string;
    applicationId: string;
    stageId: string;
    kind: StageView['determinations'][number]['kind'];
    resolvedApplicability: StageView['resolvedApplicability'];
    notes: string;
    actorTenantUserId: string;
  }): Promise<void> {
    await this.tx.client.applicationStageDetermination.create({
      data: input,
      select: { id: true },
    });
  }

  async listViews(
    tenantId: string,
    applicationId: string,
  ): Promise<StageView[]> {
    const rows = await this.tx.client.applicationStage.findMany({
      where: { tenantId, applicationId },
      select: {
        id: true,
        stageRequirementId: true,
        stageType: true,
        configuredApplicability: true,
        resolvedApplicability: true,
        progressStatus: true,
        applicationVehicleClass: {
          select: {
            id: true,
            status: true,
            vehicleClass: {
              select: { id: true, code: true, name: true, sortOrder: true },
            },
          },
        },
        determinedBy: PERSON,
        determinedAt: true,
        determinationNotes: true,
        determinations: {
          select: {
            id: true,
            kind: true,
            resolvedApplicability: true,
            notes: true,
            actor: PERSON,
            createdAt: true,
          },
          orderBy: { createdAt: 'asc' },
        },
      },
    });
    return rows;
  }
}
