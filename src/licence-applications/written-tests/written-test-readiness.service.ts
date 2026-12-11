import { Inject, Injectable } from '@nestjs/common';
import { toIsoDate } from '../../common/time/calendar-date.js';
import {
  ApplicationStageType,
  type LicenceApplicationStatus,
} from '../../generated/prisma/enums.js';
import type { AuthenticatedTenantUser } from '../../tenant/auth/interfaces/authenticated-tenant-user.js';
import { TenantPermission } from '../../tenant/permissions/tenant-permission.js';
import { tenantRoleHasPermissions } from '../../tenant/permissions/tenant-role-permissions.js';
import {
  APPLICATION_DOCUMENT_REPOSITORY,
  type ApplicationDocumentRepository,
} from '../documents/interfaces/application-document.repository.js';
import { ApplicationEligibilityService } from '../eligibility/application-eligibility.service.js';
import { summarize } from '../finances/domain/financial-ledger.js';
import { formatLkr } from '../finances/domain/money.js';
import { ApplicationFinancesService } from '../finances/application-finances.service.js';
import { MedicalProgressService } from '../medical/medical-progress.service.js';
import {
  APPLICATION_STAGE_REPOSITORY,
  type ApplicationStageRepository,
} from '../stages/interfaces/application-stage.repository.js';
import { effectiveApplicability } from '../stages/stage-rules.js';
import { TheoryProgressService } from '../theory-training/theory-progress.service.js';
import { evaluateReadiness, type Readiness } from './domain/readiness.js';
import { WrittenTestProgressService } from './written-test-progress.service.js';

export interface ReadinessSubject {
  id: string;
  status: LicenceApplicationStatus;
  versionId: string;
  dmtApplicationDate: Date | null;
}

/**
 * Readiness to record a written test appointment on a date: blockers and
 * advisory warnings from the existing sources (stages, theory progress,
 * pinned guidelines at the exam date, medical, documents, balance). Lean
 * reads: evaluated again inside the scheduling transaction.
 */
@Injectable()
export class WrittenTestReadinessService {
  constructor(
    private readonly progress: WrittenTestProgressService,
    private readonly theory: TheoryProgressService,
    private readonly medical: MedicalProgressService,
    private readonly eligibility: ApplicationEligibilityService,
    private readonly finances: ApplicationFinancesService,
    @Inject(APPLICATION_STAGE_REPOSITORY)
    private readonly stages: ApplicationStageRepository,
    @Inject(APPLICATION_DOCUMENT_REPOSITORY)
    private readonly documents: ApplicationDocumentRepository,
  ) {}

  async evaluate(
    actor: AuthenticatedTenantUser,
    application: ReadinessSubject,
    date: Date,
    /** An appointment being replaced (reschedule) doesn't block. */
    replacingAttemptId: string | null = null,
  ): Promise<Readiness> {
    const tenantId = actor.tenantId;
    const written = await this.progress.state(tenantId, application.id);
    const unresolved = written.progress.unresolved;
    const theory = await this.theory.state(tenantId, application.id);
    const stages = await this.stages.list(tenantId, application.id);
    const medicalStage = stages.find(
      (s) => s.stageType === ApplicationStageType.MEDICAL_ASSESSMENT,
    );
    const medicalApplies =
      medicalStage &&
      ['REQUIRED', 'OPTIONAL'].includes(effectiveApplicability(medicalStage));
    const medical = medicalApplies
      ? (await this.medical.state(tenantId, application.id)).progress
      : null;
    const guidelines = await this.eligibility.guidelinesAt(
      tenantId,
      {
        id: application.id,
        versionId: application.versionId,
        dmtApplicationDate: application.dmtApplicationDate,
      },
      'WRITTEN_TEST',
      date,
    );
    const missingDocuments = (
      await this.documents.list(tenantId, application.id)
    )
      .filter((d) => d.isRequired && !d.collectedAt && !d.removedAt)
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((d) => d.label);
    let outstanding: string | null = null;
    if (
      tenantRoleHasPermissions(actor.role, [
        TenantPermission.APPLICATION_FINANCE_VIEW,
      ])
    ) {
      const summary = summarize(
        await this.finances.position(tenantId, application.id),
      );
      if (summary.outstanding > 0) outstanding = formatLkr(summary.outstanding);
    }
    return evaluateReadiness({
      applicationStatus: application.status,
      applicability: written.applicability,
      hasUnresolved:
        unresolved !== null && unresolved.id !== replacingAttemptId,
      hasPass: written.progress.effectivePass !== null,
      theory: theory.stage
        ? {
            applicability: theory.applicability,
            progressStatus: theory.progress.progressStatus,
            summaryCode: theory.progress.summaryCode,
          }
        : null,
      guidelines: guidelines.map((g) => ({
        ruleId: g.ruleId,
        code: g.code,
        title: g.title,
        scopeKey: g.scopeKey,
        outcome: g.outcome,
        referenceDate: g.referenceDate ? toIsoDate(g.referenceDate) : null,
        earliestDate: g.earliestDate ? toIsoDate(g.earliestDate) : null,
      })),
      medical: medical
        ? {
            summaryCode: medical.summaryCode,
            progressStatus: medical.progressStatus,
          }
        : null,
      missingDocuments,
      outstanding,
    });
  }
}
