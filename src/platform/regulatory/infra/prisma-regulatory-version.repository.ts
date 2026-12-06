import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../../generated/prisma/client.js';
import { RegulatoryVersionStatus } from '../../../generated/prisma/enums.js';
import { AppError } from '../../../common/errors/app-error.js';
import { violatedUniqueIndex } from '../../../prisma/prisma-errors.js';
import { TransactionManager } from '../../../prisma/transaction-manager.js';
import type { RuleParameters } from '../domain/eligibility-rule-parameters.js';
import { stageScope } from '../domain/stage-catalog.js';
import type {
  AdminRef,
  NewDocumentRequirement,
  NewEligibilityRule,
  NewStageRequirement,
  VersionDetails,
  VersionHeader,
  VersionSummary,
} from '../interfaces/regulatory-config.js';
import type {
  LockedVersion,
  NewVersion,
  RegulatoryVersionRepository,
} from '../interfaces/regulatory-version.repository.js';

const VERSION_SELECT = {
  id: true,
  applicationTypeId: true,
  versionNumber: true,
  status: true,
  changeSummary: true,
  basedOnVersionId: true,
  effectiveFrom: true,
  publishedAt: true,
  publishedById: true,
  retiredAt: true,
  retiredById: true,
  createdById: true,
  createdAt: true,
  updatedAt: true,
} as const satisfies Prisma.LicenceApplicationTypeVersionSelect;

type VersionRow = Prisma.LicenceApplicationTypeVersionGetPayload<{
  select: typeof VERSION_SELECT;
}>;

const CLASS_SELECT = {
  id: true,
  code: true,
  name: true,
  sortOrder: true,
} as const satisfies Prisma.VehicleClassSelect;

const BY_CLASS_ORDER = (a: { sortOrder: number }, b: { sortOrder: number }) =>
  a.sortOrder - b.sortOrder;

const classRef = ({
  id,
  code,
  name,
}: {
  id: string;
  code: string;
  name: string;
}) => ({
  id,
  code,
  name,
});

/** Versions that took (or will take) effect: not retired before their date. */
const TOOK_EFFECT_SQL = `"status" <> 'DRAFT'
  AND ("retiredAt" IS NULL OR "retiredAt" > "effectiveFrom")`;

@Injectable()
export class PrismaRegulatoryVersionRepository implements RegulatoryVersionRepository {
  constructor(private readonly tx: TransactionManager) {}

  // Each read below is a single-relation query awaited in turn: several
  // relations in one query would run in parallel on a transaction's single
  // connection.
  async findDetails(id: string): Promise<VersionDetails | null> {
    const client = this.tx.client;
    const row = await client.licenceApplicationTypeVersion.findUnique({
      where: { id },
      select: {
        ...VERSION_SELECT,
        instructions: true,
        collectsExistingLicence: true,
        regulatorySource: true,
        verificationNotes: true,
        applicationType: { select: { id: true, code: true, name: true } },
      },
    });
    if (!row) return null;
    const [summary] = await this.summaries([row]);
    const classes = await client.applicationTypeVehicleClass.findMany({
      where: { versionId: id },
      select: { vehicleClass: { select: CLASS_SELECT } },
    });
    const documents = await client.applicationTypeDocumentRequirement.findMany({
      where: { versionId: id },
      select: {
        id: true,
        isRequired: true,
        label: true,
        instructions: true,
        sortOrder: true,
        documentType: {
          select: { id: true, code: true, name: true, isActive: true },
        },
      },
      orderBy: [{ sortOrder: 'asc' }, { label: 'asc' }],
    });
    const stages = await client.applicationTypeStageRequirement.findMany({
      where: { versionId: id },
      select: {
        id: true,
        stageType: true,
        applicability: true,
        instructions: true,
        sortOrder: true,
      },
      orderBy: [{ sortOrder: 'asc' }, { stageType: 'asc' }],
    });
    const rules = await client.applicationTypeEligibilityRule.findMany({
      where: { versionId: id },
      select: {
        id: true,
        code: true,
        title: true,
        description: true,
        ruleType: true,
        parameters: true,
        evaluationPoint: true,
        requiresAcknowledgement: true,
        sortOrder: true,
        regulatoryReference: true,
        verificationNote: true,
        vehicleClasses: { select: { vehicleClass: { select: CLASS_SELECT } } },
      },
      orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
    });
    return {
      ...summary!,
      applicationType: row.applicationType,
      instructions: row.instructions,
      collectsExistingLicence: row.collectsExistingLicence,
      regulatorySource: row.regulatorySource,
      verificationNotes: row.verificationNotes,
      vehicleClasses: classes
        .map((c) => c.vehicleClass)
        .sort(BY_CLASS_ORDER)
        .map(classRef),
      documentRequirements: documents,
      stageRequirements: stages.map((s) => ({
        ...s,
        scope: stageScope(s.stageType),
      })),
      eligibilityRules: rules.map(
        ({ vehicleClasses, parameters, ...rule }) => ({
          ...rule,
          parameters: parameters as RuleParameters,
          vehicleClasses: vehicleClasses
            .map((c) => c.vehicleClass)
            .sort(BY_CLASS_ORDER)
            .map(classRef),
        }),
      ),
    };
  }

  async listForType(applicationTypeId: string): Promise<VersionSummary[]> {
    const rows = await this.tx.client.licenceApplicationTypeVersion.findMany({
      where: { applicationTypeId },
      select: VERSION_SELECT,
      orderBy: { versionNumber: 'desc' },
    });
    return this.summaries(rows);
  }

  async lock(id: string): Promise<LockedVersion | null> {
    const rows = await this.tx.client.$queryRaw<LockedVersion[]>`
      SELECT id, "applicationTypeId", "versionNumber", status::text AS status,
             "effectiveFrom"
      FROM licence_application_type_versions
      WHERE id = ${id}::uuid
      FOR UPDATE`;
    return rows[0] ?? null;
  }

  async findDraftId(applicationTypeId: string): Promise<string | null> {
    const row = await this.tx.client.licenceApplicationTypeVersion.findFirst({
      where: { applicationTypeId, status: RegulatoryVersionStatus.DRAFT },
      select: { id: true },
    });
    return row?.id ?? null;
  }

  async draftIds(applicationTypeIds: string[]): Promise<Map<string, string>> {
    const rows = await this.tx.client.licenceApplicationTypeVersion.findMany({
      where: {
        applicationTypeId: { in: applicationTypeIds },
        status: RegulatoryVersionStatus.DRAFT,
      },
      select: { id: true, applicationTypeId: true },
    });
    return new Map(rows.map((r) => [r.applicationTypeId, r.id]));
  }

  async applicationTypeIdOf(id: string): Promise<string | null> {
    const row = await this.tx.client.licenceApplicationTypeVersion.findUnique({
      where: { id },
      select: { applicationTypeId: true },
    });
    return row?.applicationTypeId ?? null;
  }

  async maxVersionNumber(applicationTypeId: string): Promise<number> {
    const result = await this.tx.client.licenceApplicationTypeVersion.aggregate(
      {
        where: { applicationTypeId },
        _max: { versionNumber: true },
      },
    );
    return result._max.versionNumber ?? 0;
  }

  async latestEffectiveFrom(applicationTypeId: string): Promise<Date | null> {
    const rows = await this.tx.client.$queryRawUnsafe<
      { latest: Date | null }[]
    >(
      `SELECT max("effectiveFrom") AS latest
       FROM licence_application_type_versions
       WHERE "applicationTypeId" = $1::uuid AND ${TOOK_EFFECT_SQL}`,
      applicationTypeId,
    );
    return rows[0]?.latest ?? null;
  }

  async versionInForce(
    applicationTypeId: string,
    at: Date,
  ): Promise<{ id: string; status: RegulatoryVersionStatus } | null> {
    const ids = await this.inForceIds([applicationTypeId], at);
    return ids[0] ?? null;
  }

  async versionsInForce(
    applicationTypeIds: string[],
    at: Date,
  ): Promise<Map<string, VersionSummary>> {
    if (applicationTypeIds.length === 0) return new Map();
    const ids = await this.inForceIds(applicationTypeIds, at);
    if (ids.length === 0) return new Map();
    const rows = await this.tx.client.licenceApplicationTypeVersion.findMany({
      where: { id: { in: ids.map((v) => v.id) } },
      select: VERSION_SELECT,
    });
    const summaries = await this.summaries(rows);
    return new Map(summaries.map((s) => [s.applicationTypeId, s]));
  }

  async create(input: NewVersion): Promise<string> {
    try {
      const row = await this.tx.client.licenceApplicationTypeVersion.create({
        data: input,
        select: { id: true },
      });
      return row.id;
    } catch (error) {
      if (
        violatedUniqueIndex(error, [
          'licence_application_type_versions_one_draft_key',
        ]) === 'licence_application_type_versions_one_draft_key'
      ) {
        throw draftExists();
      }
      throw error;
    }
  }

  async copyContent(fromId: string, toId: string): Promise<void> {
    const client = this.tx.client;
    const source = await client.licenceApplicationTypeVersion.findUniqueOrThrow(
      {
        where: { id: fromId },
        select: {
          instructions: true,
          collectsExistingLicence: true,
          regulatorySource: true,
          verificationNotes: true,
        },
      },
    );
    await this.updateHeader(toId, source);
    const classes = await client.applicationTypeVehicleClass.findMany({
      where: { versionId: fromId },
      select: { vehicleClassId: true },
    });
    await this.replaceVehicleClasses(
      toId,
      classes.map((c) => c.vehicleClassId),
    );
    const documents = await client.applicationTypeDocumentRequirement.findMany({
      where: { versionId: fromId },
      select: {
        documentTypeId: true,
        isRequired: true,
        label: true,
        instructions: true,
        sortOrder: true,
      },
    });
    await this.replaceDocumentRequirements(toId, documents);
    const stages = await client.applicationTypeStageRequirement.findMany({
      where: { versionId: fromId },
      select: {
        stageType: true,
        applicability: true,
        instructions: true,
        sortOrder: true,
      },
    });
    await this.replaceStageRequirements(toId, stages);
    const rules = await client.applicationTypeEligibilityRule.findMany({
      where: { versionId: fromId },
      select: {
        code: true,
        title: true,
        description: true,
        ruleType: true,
        parameters: true,
        evaluationPoint: true,
        requiresAcknowledgement: true,
        sortOrder: true,
        regulatoryReference: true,
        verificationNote: true,
        vehicleClasses: { select: { vehicleClassId: true } },
      },
    });
    await this.replaceEligibilityRules(
      toId,
      rules.map(({ vehicleClasses, parameters, ...rule }) => ({
        ...rule,
        parameters: parameters as RuleParameters,
        vehicleClassIds: vehicleClasses.map((c) => c.vehicleClassId),
      })),
    );
  }

  async updateHeader(
    id: string,
    change: Partial<VersionHeader>,
  ): Promise<void> {
    await this.tx.client.licenceApplicationTypeVersion.update({
      where: { id },
      data: change,
      select: { id: true },
    });
  }

  async replaceVehicleClasses(
    id: string,
    vehicleClassIds: string[],
  ): Promise<void> {
    const client = this.tx.client;
    await client.applicationTypeVehicleClass.deleteMany({
      where: { versionId: id },
    });
    if (vehicleClassIds.length > 0) {
      await client.applicationTypeVehicleClass.createMany({
        data: vehicleClassIds.map((vehicleClassId) => ({
          versionId: id,
          vehicleClassId,
        })),
      });
    }
    await this.touch(id);
  }

  async replaceDocumentRequirements(
    id: string,
    requirements: NewDocumentRequirement[],
  ): Promise<void> {
    const client = this.tx.client;
    await client.applicationTypeDocumentRequirement.deleteMany({
      where: { versionId: id },
    });
    if (requirements.length > 0) {
      await client.applicationTypeDocumentRequirement.createMany({
        data: requirements.map((r) => ({ ...r, versionId: id })),
      });
    }
    await this.touch(id);
  }

  async replaceStageRequirements(
    id: string,
    stages: NewStageRequirement[],
  ): Promise<void> {
    const client = this.tx.client;
    await client.applicationTypeStageRequirement.deleteMany({
      where: { versionId: id },
    });
    if (stages.length > 0) {
      await client.applicationTypeStageRequirement.createMany({
        data: stages.map((s) => ({ ...s, versionId: id })),
      });
    }
    await this.touch(id);
  }

  async replaceEligibilityRules(
    id: string,
    rules: NewEligibilityRule[],
  ): Promise<void> {
    const client = this.tx.client;
    // Rule class scopes cascade with their rules.
    await client.applicationTypeEligibilityRule.deleteMany({
      where: { versionId: id },
    });
    for (const { vehicleClassIds, parameters, ...rule } of rules) {
      const created = await client.applicationTypeEligibilityRule.create({
        data: {
          ...rule,
          versionId: id,
          parameters: parameters as Prisma.InputJsonObject,
        },
        select: { id: true },
      });
      if (vehicleClassIds.length > 0) {
        await client.applicationTypeEligibilityRuleVehicleClass.createMany({
          data: vehicleClassIds.map((vehicleClassId) => ({
            ruleId: created.id,
            vehicleClassId,
          })),
        });
      }
    }
    await this.touch(id);
  }

  async publish(
    id: string,
    input: {
      effectiveFrom: Date;
      publishedAt: Date;
      publishedById: string;
      changeSummary: string;
    },
  ): Promise<void> {
    try {
      await this.tx.client.licenceApplicationTypeVersion.update({
        where: { id },
        data: { ...input, status: RegulatoryVersionStatus.PUBLISHED },
        select: { id: true },
      });
    } catch (error) {
      if (
        violatedUniqueIndex(error, [
          'licence_application_type_versions_effective_key',
        ]) === 'licence_application_type_versions_effective_key'
      ) {
        throw new AppError(
          'CONFLICT',
          'REGULATORY_EFFECTIVE_DATE_TAKEN',
          'Another version of this type takes effect at the same time',
        );
      }
      throw error;
    }
  }

  async retire(id: string, input: { at: Date; byId: string }): Promise<void> {
    await this.tx.client.licenceApplicationTypeVersion.update({
      where: { id },
      data: {
        status: RegulatoryVersionStatus.RETIRED,
        retiredAt: input.at,
        retiredById: input.byId,
      },
      select: { id: true },
    });
  }

  async delete(id: string): Promise<void> {
    await this.tx.client.licenceApplicationTypeVersion.delete({
      where: { id },
      select: { id: true },
    });
  }

  private async inForceIds(
    applicationTypeIds: string[],
    at: Date,
  ): Promise<{ id: string; status: RegulatoryVersionStatus }[]> {
    return this.tx.client.$queryRawUnsafe<
      { id: string; status: RegulatoryVersionStatus }[]
    >(
      `SELECT DISTINCT ON ("applicationTypeId") id, status::text AS status
       FROM licence_application_type_versions
       WHERE "applicationTypeId" = ANY($1::uuid[])
         AND "effectiveFrom" <= $2
         AND ${TOOK_EFFECT_SQL}
       ORDER BY "applicationTypeId", "effectiveFrom" DESC`,
      applicationTypeIds,
      at,
    );
  }

  /** Content edits bump the version's updatedAt (drafts only). */
  private async touch(id: string): Promise<void> {
    await this.tx.client.licenceApplicationTypeVersion.update({
      where: { id },
      data: { updatedAt: new Date() },
      select: { id: true },
    });
  }

  private async summaries(rows: VersionRow[]): Promise<VersionSummary[]> {
    const adminIds = [
      ...new Set(
        rows.flatMap((r) =>
          [r.publishedById, r.retiredById, r.createdById].filter(
            (id): id is string => id !== null,
          ),
        ),
      ),
    ];
    const admins =
      adminIds.length === 0
        ? []
        : await this.tx.client.platformAdminUser.findMany({
            where: { id: { in: adminIds } },
            select: { id: true, fullName: true },
          });
    const byId = new Map(admins.map((a) => [a.id, a]));
    const ref = (id: string | null): AdminRef | null =>
      id ? (byId.get(id) ?? { id, fullName: 'Unknown' }) : null;
    return rows.map(({ publishedById, retiredById, createdById, ...row }) => ({
      ...row,
      publishedBy: ref(publishedById),
      retiredBy: ref(retiredById),
      createdBy: ref(createdById),
    }));
  }
}

function draftExists(): AppError {
  return new AppError(
    'CONFLICT',
    'REGULATORY_DRAFT_EXISTS',
    'This application type already has a draft version',
  );
}
