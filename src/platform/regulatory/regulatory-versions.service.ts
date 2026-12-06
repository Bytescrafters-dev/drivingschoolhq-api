import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../common/clock/clock.js';
import { AppError } from '../../common/errors/app-error.js';
import type { RequestMeta } from '../../common/http/request-meta.js';
import {
  type ApplicationStageType,
  type EligibilityEvaluationPoint,
  type EligibilityRuleType,
  RegulatoryVersionStatus,
  type StageApplicability,
} from '../../generated/prisma/enums.js';
import { TransactionManager } from '../../prisma/transaction-manager.js';
import { VehicleClassCatalogService } from '../../reference-data/vehicle-classes/vehicle-class-catalog.service.js';
import type { AuthenticatedPlatformAdmin } from '../admin-auth/interfaces/authenticated-platform-admin.js';
import {
  PlatformAuditAction,
  PlatformAuditTarget,
} from '../audit/common/platform-audit-action.js';
import type { AuditMetadata } from '../audit/interfaces/platform-audit.repository.js';
import { PlatformAuditService } from '../audit/platform-audit.service.js';
import {
  parseRuleParameters,
  RULE_TYPES,
  referencedClassCodes,
  RuleParameterError,
} from './domain/eligibility-rule-parameters.js';
import { applicabilityAllowed, STAGE_CATALOG } from './domain/stage-catalog.js';
import {
  type ValidationIssue,
  validateVersion,
} from './domain/version-validation.js';
import {
  REGULATORY_CATALOG_REPOSITORY,
  type RegulatoryCatalogRepository,
} from './interfaces/regulatory-catalog.repository.js';
import type {
  NewDocumentRequirement,
  NewEligibilityRule,
  NewStageRequirement,
  VersionDetails,
  VersionHeader,
  VersionSummary,
} from './interfaces/regulatory-config.js';
import {
  type LockedVersion,
  REGULATORY_VERSION_REPOSITORY,
  type RegulatoryVersionRepository,
} from './interfaces/regulatory-version.repository.js';
import {
  applicationTypeNotFound,
  normalizeText,
} from './regulatory-catalog.service.js';

export interface DocumentRequirementInput {
  documentTypeCode: string;
  isRequired: boolean;
  /** Defaults to the document type's name. */
  label?: string | null;
  instructions?: string | null;
  sortOrder?: number;
}

export interface StageRequirementInput {
  stageType: ApplicationStageType;
  applicability: StageApplicability;
  instructions?: string | null;
  sortOrder?: number;
}

export interface EligibilityRuleInput {
  code: string;
  title: string;
  description?: string | null;
  ruleType: EligibilityRuleType;
  parameters: unknown;
  evaluationPoint: EligibilityEvaluationPoint;
  requiresAcknowledgement: boolean;
  sortOrder?: number;
  regulatoryReference?: string | null;
  verificationNote?: string | null;
  /** Empty or omitted = every requested class. */
  vehicleClassCodes?: string[];
}

export type VersionHeaderInput = Partial<VersionHeader>;

/**
 * Versioned regulatory configuration. A version is edited only while DRAFT
 * (one per type); publication validates the whole configuration and freezes
 * it. The version applying to new applications is the latest one in force;
 * effective dates only move forward. Each mutation locks the version row and
 * is audited in the same transaction.
 */
@Injectable()
export class RegulatoryVersionsService {
  constructor(
    @Inject(REGULATORY_VERSION_REPOSITORY)
    private readonly versions: RegulatoryVersionRepository,
    @Inject(REGULATORY_CATALOG_REPOSITORY)
    private readonly catalog: RegulatoryCatalogRepository,
    private readonly classes: VehicleClassCatalogService,
    private readonly audit: PlatformAuditService,
    private readonly tx: TransactionManager,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async get(id: string): Promise<VersionDetails> {
    const version = await this.versions.findDetails(id);
    if (!version) throw versionNotFound();
    return version;
  }

  async listForType(applicationTypeId: string): Promise<VersionSummary[]> {
    if (!(await this.catalog.findApplicationType(applicationTypeId))) {
      throw applicationTypeNotFound();
    }
    return this.versions.listForType(applicationTypeId);
  }

  /** A new draft, empty or a copy of another version of the same type. */
  async createDraft(
    actor: AuthenticatedPlatformAdmin,
    applicationTypeId: string,
    input: { cloneFromVersionId?: string },
    meta: RequestMeta,
  ): Promise<VersionDetails> {
    const id = await this.tx.run(async () => {
      const type = await this.catalog.lockApplicationType(applicationTypeId);
      if (!type) throw applicationTypeNotFound();
      const existing = await this.versions.findDraftId(applicationTypeId);
      if (existing) throw draftExists(existing);
      let source: LockedVersion | null = null;
      if (input.cloneFromVersionId) {
        source = await this.versions.lock(input.cloneFromVersionId);
        if (!source || source.applicationTypeId !== applicationTypeId) {
          throw new AppError(
            'BAD_REQUEST',
            'INVALID_CLONE_SOURCE',
            'Copy from a version of the same application type',
          );
        }
      }
      const versionNumber =
        (await this.versions.maxVersionNumber(applicationTypeId)) + 1;
      const created = await this.versions.create({
        applicationTypeId,
        versionNumber,
        createdById: actor.id,
        basedOnVersionId: source?.id ?? null,
      });
      if (source) await this.versions.copyContent(source.id, created);
      await this.record(actor, meta, created, {
        action: PlatformAuditAction.REGULATORY_VERSION_CREATED,
        metadata: {
          applicationTypeCode: type.code,
          versionNumber,
          clonedFromVersionNumber: source?.versionNumber ?? null,
        },
      });
      return created;
    });
    return this.get(id);
  }

  async updateHeader(
    actor: AuthenticatedPlatformAdmin,
    id: string,
    input: VersionHeaderInput,
    meta: RequestMeta,
  ): Promise<VersionDetails> {
    const change: Partial<VersionHeader> = {
      ...(input.instructions !== undefined
        ? { instructions: normalizeText(input.instructions) }
        : {}),
      ...(input.collectsExistingLicence !== undefined
        ? { collectsExistingLicence: input.collectsExistingLicence }
        : {}),
      ...(input.changeSummary !== undefined
        ? { changeSummary: normalizeText(input.changeSummary) }
        : {}),
      ...(input.regulatorySource !== undefined
        ? { regulatorySource: normalizeText(input.regulatorySource) }
        : {}),
      ...(input.verificationNotes !== undefined
        ? { verificationNotes: normalizeText(input.verificationNotes) }
        : {}),
    };
    await this.editDraft(actor, id, meta, 'details', async () => {
      await this.versions.updateHeader(id, change);
      return { fields: Object.keys(change) };
    });
    return this.get(id);
  }

  async setVehicleClasses(
    actor: AuthenticatedPlatformAdmin,
    id: string,
    codes: string[],
    meta: RequestMeta,
  ): Promise<VersionDetails> {
    assertNoDuplicates(
      codes.map((c) => c.trim().toUpperCase()),
      'DUPLICATE_VEHICLE_CLASS',
      'vehicle class',
    );
    const resolved = await this.classes.resolveCodes(codes);
    await this.editDraft(actor, id, meta, 'vehicleClasses', async () => {
      await this.versions.replaceVehicleClasses(
        id,
        resolved.map((c) => c.id),
      );
      return { classCodes: resolved.map((c) => c.code) };
    });
    return this.get(id);
  }

  async setDocumentRequirements(
    actor: AuthenticatedPlatformAdmin,
    id: string,
    input: DocumentRequirementInput[],
    meta: RequestMeta,
  ): Promise<VersionDetails> {
    const codes = input.map((r) => r.documentTypeCode.trim().toUpperCase());
    assertNoDuplicates(
      codes,
      'DUPLICATE_DOCUMENT_REQUIREMENT',
      'document type',
    );
    await this.editDraft(actor, id, meta, 'documentRequirements', async () => {
      const types = new Map(
        (await this.catalog.findDocumentTypesByCodes(codes)).map((t) => [
          t.code,
          t,
        ]),
      );
      const requirements: NewDocumentRequirement[] = input.map((r, index) => {
        const type = types.get(codes[index]!);
        if (!type) {
          throw new AppError(
            'BAD_REQUEST',
            'UNKNOWN_DOCUMENT_TYPE',
            `Unknown document type: ${codes[index]}`,
          );
        }
        if (!type.isActive) {
          throw new AppError(
            'BAD_REQUEST',
            'DOCUMENT_TYPE_INACTIVE',
            `Document type ${type.code} is inactive`,
          );
        }
        return {
          documentTypeId: type.id,
          isRequired: r.isRequired,
          label: normalizeText(r.label) ?? type.name,
          instructions: normalizeText(r.instructions),
          sortOrder: r.sortOrder ?? index + 1,
        };
      });
      await this.versions.replaceDocumentRequirements(id, requirements);
      return {
        documents: requirements.map((r, index) => ({
          code: codes[index],
          isRequired: r.isRequired,
        })),
      };
    });
    return this.get(id);
  }

  async setStageRequirements(
    actor: AuthenticatedPlatformAdmin,
    id: string,
    input: StageRequirementInput[],
    meta: RequestMeta,
  ): Promise<VersionDetails> {
    assertNoDuplicates(
      input.map((s) => s.stageType),
      'DUPLICATE_STAGE_REQUIREMENT',
      'stage',
    );
    for (const s of input) {
      if (!applicabilityAllowed(s.stageType, s.applicability)) {
        throw new AppError(
          'BAD_REQUEST',
          'STAGE_APPLICABILITY_NOT_ALLOWED',
          `${s.stageType} cannot be ${s.applicability} (allowed: ${STAGE_CATALOG[s.stageType].applicabilities.join(', ')})`,
        );
      }
    }
    const stages: NewStageRequirement[] = input.map((s, index) => ({
      stageType: s.stageType,
      applicability: s.applicability,
      instructions: normalizeText(s.instructions),
      sortOrder: s.sortOrder ?? index + 1,
    }));
    await this.editDraft(actor, id, meta, 'stageRequirements', async () => {
      await this.versions.replaceStageRequirements(id, stages);
      return {
        stages: stages.map((s) => ({
          stageType: s.stageType,
          applicability: s.applicability,
        })),
      };
    });
    return this.get(id);
  }

  async setEligibilityRules(
    actor: AuthenticatedPlatformAdmin,
    id: string,
    input: EligibilityRuleInput[],
    meta: RequestMeta,
  ): Promise<VersionDetails> {
    const codes = input.map((r) => r.code.trim().toUpperCase());
    assertNoDuplicates(codes, 'DUPLICATE_ELIGIBILITY_RULE', 'rule code');
    const rules: NewEligibilityRule[] = [];
    for (const [index, r] of input.entries()) {
      const code = codes[index]!;
      if (!RULE_TYPES[r.ruleType].points.includes(r.evaluationPoint)) {
        throw new AppError(
          'BAD_REQUEST',
          'RULE_EVALUATION_POINT_NOT_ALLOWED',
          `${code}: ${r.ruleType} cannot be evaluated at ${r.evaluationPoint} (allowed: ${RULE_TYPES[r.ruleType].points.join(', ')})`,
        );
      }
      let parameters;
      try {
        parameters = parseRuleParameters(r.ruleType, r.parameters);
      } catch (error) {
        if (!(error instanceof RuleParameterError)) throw error;
        throw new AppError(
          'BAD_REQUEST',
          'INVALID_RULE_PARAMETERS',
          `${code}: ${error.message}`,
          { rule: code },
        );
      }
      // Throws UNKNOWN_VEHICLE_CLASS for codes outside the catalogue.
      await this.classes.resolveCodes(referencedClassCodes(parameters));
      const scope = await this.classes.resolveCodes(r.vehicleClassCodes ?? []);
      rules.push({
        code,
        title: r.title.trim(),
        description: normalizeText(r.description),
        ruleType: r.ruleType,
        parameters,
        evaluationPoint: r.evaluationPoint,
        requiresAcknowledgement: r.requiresAcknowledgement,
        sortOrder: r.sortOrder ?? index + 1,
        regulatoryReference: normalizeText(r.regulatoryReference),
        verificationNote: normalizeText(r.verificationNote),
        vehicleClassIds: scope.map((c) => c.id),
      });
    }
    await this.editDraft(actor, id, meta, 'eligibilityRules', async () => {
      await this.versions.replaceEligibilityRules(id, rules);
      return {
        rules: rules.map((r) => ({ code: r.code, ruleType: r.ruleType })),
      };
    });
    return this.get(id);
  }

  /** Publication issues of a version (empty = publishable). */
  async validate(id: string): Promise<ValidationIssue[]> {
    return this.issuesOf(await this.get(id));
  }

  /**
   * Freezes a draft. It applies to new applications from `effectiveFrom`
   * (default now; never in the past, and after every earlier version's
   * date so versions take effect in order).
   */
  async publish(
    actor: AuthenticatedPlatformAdmin,
    id: string,
    input: {
      effectiveFrom?: Date;
      changeSummary: string;
      acknowledgeVerificationNotes?: boolean;
    },
    meta: RequestMeta,
  ): Promise<VersionDetails> {
    const changeSummary = normalizeText(input.changeSummary);
    if (!changeSummary) {
      throw new AppError(
        'BAD_REQUEST',
        'CHANGE_SUMMARY_REQUIRED',
        'Describe what this version changes',
      );
    }
    await this.tx.run(async () => {
      // Lock order everywhere: application type, then version.
      const typeId = await this.versions.applicationTypeIdOf(id);
      if (!typeId) throw versionNotFound();
      const type = await this.catalog.lockApplicationType(typeId);
      const version = await this.lockDraft(id);
      const now = this.clock.now();
      const effectiveFrom = input.effectiveFrom ?? now;
      if (effectiveFrom.getTime() < now.getTime()) {
        throw new AppError(
          'BAD_REQUEST',
          'EFFECTIVE_FROM_IN_PAST',
          'A version cannot take effect in the past',
        );
      }
      const latest = await this.versions.latestEffectiveFrom(
        version.applicationTypeId,
      );
      if (latest && effectiveFrom.getTime() <= latest.getTime()) {
        throw new AppError(
          'CONFLICT',
          'REGULATORY_EFFECTIVE_DATE_CONFLICT',
          'Versions take effect in order: choose a time after the latest scheduled version (or retire it first)',
          { latestEffectiveFrom: latest.toISOString() },
        );
      }
      const details = (await this.versions.findDetails(id))!;
      const issues = await this.issuesOf(details);
      if (issues.length > 0) {
        throw new AppError(
          'CONFLICT',
          'REGULATORY_VERSION_INVALID',
          'The version is incomplete or invalid; fix the listed issues',
          { issues },
        );
      }
      // Open research notes mean something is still unconfirmed: publishing
      // must be a conscious decision, recorded in the audit.
      const notes = verificationNotesOf(details);
      if (notes.length > 0 && input.acknowledgeVerificationNotes !== true) {
        throw new AppError(
          'CONFLICT',
          'VERIFICATION_NOTES_NOT_ACKNOWLEDGED',
          'This version still has verification notes; resolve and clear them, or acknowledge them to publish anyway',
          { notes },
        );
      }
      await this.versions.publish(id, {
        effectiveFrom,
        publishedAt: now,
        publishedById: actor.id,
        changeSummary,
      });
      await this.record(actor, meta, id, {
        action: PlatformAuditAction.REGULATORY_VERSION_PUBLISHED,
        metadata: {
          applicationTypeCode: type!.code,
          versionNumber: version.versionNumber,
          effectiveFrom: effectiveFrom.toISOString(),
          changeSummary,
          acknowledgedVerificationNotes: notes,
        },
      });
    });
    return this.get(id);
  }

  /**
   * Withdraws a published version from new applications. Retiring the version
   * in force leaves the type without one (no fallback to an older version);
   * retiring a scheduled version cancels it. Existing applications keep it.
   */
  async retire(
    actor: AuthenticatedPlatformAdmin,
    id: string,
    meta: RequestMeta,
  ): Promise<VersionDetails> {
    await this.tx.run(async () => {
      const version = await this.versions.lock(id);
      if (!version) throw versionNotFound();
      if (version.status !== RegulatoryVersionStatus.PUBLISHED) {
        throw new AppError(
          'CONFLICT',
          'REGULATORY_VERSION_NOT_PUBLISHED',
          'Only published versions can be retired',
        );
      }
      const now = this.clock.now();
      await this.versions.retire(id, { at: now, byId: actor.id });
      const type = await this.catalog.findApplicationType(
        version.applicationTypeId,
      );
      await this.record(actor, meta, id, {
        action: PlatformAuditAction.REGULATORY_VERSION_RETIRED,
        metadata: {
          applicationTypeCode: type!.code,
          versionNumber: version.versionNumber,
          tookEffect: version.effectiveFrom!.getTime() <= now.getTime(),
        },
      });
    });
    return this.get(id);
  }

  async deleteDraft(
    actor: AuthenticatedPlatformAdmin,
    id: string,
    meta: RequestMeta,
  ): Promise<void> {
    await this.tx.run(async () => {
      const version = await this.lockDraft(id);
      const type = await this.catalog.findApplicationType(
        version.applicationTypeId,
      );
      await this.versions.delete(id);
      await this.record(actor, meta, id, {
        action: PlatformAuditAction.REGULATORY_VERSION_DELETED,
        metadata: {
          applicationTypeCode: type!.code,
          versionNumber: version.versionNumber,
        },
      });
    });
  }

  private async issuesOf(version: VersionDetails): Promise<ValidationIssue[]> {
    const known = new Set((await this.classes.list()).map((c) => c.code));
    return validateVersion(version, known);
  }

  private async editDraft(
    actor: AuthenticatedPlatformAdmin,
    id: string,
    meta: RequestMeta,
    section: string,
    work: () => Promise<AuditMetadata>,
  ): Promise<void> {
    await this.tx.run(async () => {
      const version = await this.lockDraft(id);
      const details = await work();
      await this.record(actor, meta, id, {
        action: PlatformAuditAction.REGULATORY_VERSION_UPDATED,
        metadata: { versionNumber: version.versionNumber, section, ...details },
      });
    });
  }

  private async lockDraft(id: string): Promise<LockedVersion> {
    const version = await this.versions.lock(id);
    if (!version) throw versionNotFound();
    if (version.status !== RegulatoryVersionStatus.DRAFT) {
      throw new AppError(
        'CONFLICT',
        'REGULATORY_VERSION_NOT_DRAFT',
        'Published versions are immutable; create a new draft to change them',
      );
    }
    return version;
  }

  private record(
    actor: AuthenticatedPlatformAdmin,
    meta: RequestMeta,
    versionId: string,
    entry: { action: PlatformAuditAction; metadata: AuditMetadata },
  ): Promise<void> {
    return this.audit.record({
      actorAdminId: actor.id,
      meta,
      target: { type: PlatformAuditTarget.REGULATORY_VERSION, id: versionId },
      ...entry,
    });
  }
}

/** Version- and rule-level research notes still present on a version. */
function verificationNotesOf(
  version: VersionDetails,
): { ref: string; note: string }[] {
  return [
    ...(version.verificationNotes
      ? [{ ref: 'VERSION', note: version.verificationNotes }]
      : []),
    ...version.eligibilityRules.flatMap((rule) =>
      rule.verificationNote
        ? [{ ref: rule.code, note: rule.verificationNote }]
        : [],
    ),
  ];
}

function assertNoDuplicates(
  values: readonly string[],
  code: string,
  what: string,
): void {
  const duplicated = values.filter((v, i) => values.indexOf(v) !== i);
  if (duplicated.length > 0) {
    throw new AppError(
      'BAD_REQUEST',
      code,
      `Each ${what} can be listed once (duplicated: ${[...new Set(duplicated)].join(', ')})`,
    );
  }
}

export function versionNotFound(): AppError {
  return new AppError(
    'NOT_FOUND',
    'REGULATORY_VERSION_NOT_FOUND',
    'Regulatory version not found',
  );
}

function draftExists(draftVersionId: string): AppError {
  return new AppError(
    'CONFLICT',
    'REGULATORY_DRAFT_EXISTS',
    'This application type already has a draft version',
    { draftVersionId },
  );
}
