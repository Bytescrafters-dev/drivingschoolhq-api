import { Test, type TestingModule } from '@nestjs/testing';
import { AppModule } from '../../src/app.module.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import {
  ApplicationStageType,
  RegulatoryVersionStatus,
  StageApplicability,
} from '../../src/generated/prisma/enums.js';
import {
  REGULATORY_VERSION_REPOSITORY,
  type RegulatoryVersionRepository,
} from '../../src/platform/regulatory/interfaces/regulatory-version.repository.js';
import { RegulatoryConfigReader } from '../../src/platform/regulatory/regulatory-config-reader.service.js';
import { RegulatoryVersionsService } from '../../src/platform/regulatory/regulatory-versions.service.js';
import { createTestPrisma, resetDatabase } from '../support/database.js';
import { META, actorFrom } from '../support/fakes.js';
import { createPlatformAdmin } from '../support/platform-fixtures.js';
import {
  SEEDED_TYPE_CODES,
  applicationTypeId,
} from '../support/regulatory-fixtures.js';

const HOUR = 3_600_000;
/** The seeded drafts carry research notes; tests publish them knowingly. */
const ACK = { acknowledgeVerificationNotes: true } as const;

describe('Regulatory configuration persistence (real database)', () => {
  let prisma: PrismaClient;
  let moduleRef: TestingModule;
  let versions: RegulatoryVersionsService;
  let reader: RegulatoryConfigReader;

  beforeAll(async () => {
    prisma = createTestPrisma();
    moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    await moduleRef.init();
    versions = moduleRef.get(RegulatoryVersionsService);
    reader = moduleRef.get(RegulatoryConfigReader);
  });

  afterAll(async () => {
    await moduleRef.close();
    await prisma.$disconnect();
  });

  beforeEach(() => resetDatabase(prisma));

  async function admin() {
    return actorFrom(await createPlatformAdmin(prisma));
  }

  async function draftOf(code: string): Promise<string> {
    return (
      await prisma.licenceApplicationTypeVersion.findFirstOrThrow({
        where: { applicationType: { code }, status: 'DRAFT' },
        select: { id: true },
      })
    ).id;
  }

  it('seeds the four types as publishable drafts matching the agreed matrices', async () => {
    const seeded = await prisma.licenceApplicationTypeVersion.findMany({
      select: {
        status: true,
        versionNumber: true,
        applicationType: { select: { code: true } },
      },
    });
    expect(seeded.map((v) => v.applicationType.code).sort()).toEqual(
      [...SEEDED_TYPE_CODES].sort(),
    );
    expect(
      seeded.every(
        (v) =>
          v.status === RegulatoryVersionStatus.DRAFT && v.versionNumber === 1,
      ),
    ).toBe(true);

    for (const code of SEEDED_TYPE_CODES) {
      expect(await versions.validate(await draftOf(code))).toEqual([]);
    }

    const heavy = await versions.get(await draftOf('FIRST_HEAVY_LICENCE'));
    expect(heavy.vehicleClasses.map((c) => c.code)).toEqual([
      'C1',
      'C',
      'D1',
      'D',
    ]);
    expect(
      heavy.documentRequirements.map((d) => [
        d.documentType.code,
        d.isRequired,
      ]),
    ).toEqual([
      ['IDENTITY_DOCUMENT', true],
      ['MEDICAL_CERTIFICATE', true],
      ['EXISTING_DRIVING_LICENCE', true],
      ['PASSPORT_SIZE_PHOTOGRAPHS', false],
    ]);
    const height = heavy.eligibilityRules.find(
      (r) => r.code === 'HEIGHT_C1_D1',
    );
    expect(height).toMatchObject({
      parameters: { centimetres: 147.32 },
      vehicleClasses: [
        expect.objectContaining({ code: 'C1' }),
        expect.objectContaining({ code: 'D1' }),
      ],
    });
    expect(
      heavy.eligibilityRules.find((r) => r.code === 'LIGHT_HOLDING_24M'),
    ).toMatchObject({
      evaluationPoint: 'DMT_APPLICATION',
      parameters: { months: 24, qualifyingClassCodes: ['B', 'B1'] },
    });

    const addHeavy = await versions.get(await draftOf('EXTEND_HEAVY_CLASS'));
    expect(
      Object.fromEntries(
        addHeavy.stageRequirements.map((s) => [s.stageType, s.applicability]),
      ),
    ).toMatchObject({
      WRITTEN_TEST: 'CONDITIONAL',
      THEORY_TRAINING: 'CONDITIONAL',
      LEARNER_PERMIT: 'CONDITIONAL',
      PRACTICAL_TEST: 'REQUIRED',
    });
    const addLight = await versions.get(await draftOf('EXTEND_LIGHT_CLASS'));
    expect(
      addLight.stageRequirements.find((s) => s.stageType === 'WRITTEN_TEST')
        ?.applicability,
    ).toBe('EXEMPT');
  });

  it('allows one draft per type even under concurrent requests', async () => {
    const a = await admin();
    const typeId = await applicationTypeId(prisma, 'FIRST_LIGHT_LICENCE');
    await versions.publish(
      a,
      await draftOf('FIRST_LIGHT_LICENCE'),
      { ...ACK, changeSummary: 'Initial' },
      META,
    );

    const results = await Promise.allSettled(
      [1, 2, 3].map(() => versions.createDraft(a, typeId, {}, META)),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    for (const r of results.filter((r) => r.status === 'rejected')) {
      expect((r as PromiseRejectedResult).reason).toMatchObject({
        code: expect.stringMatching(
          /REGULATORY_DRAFT_EXISTS|CONCURRENT_UPDATE/,
        ),
      });
    }
    const all = await prisma.licenceApplicationTypeVersion.findMany({
      where: { applicationTypeId: typeId },
      orderBy: { versionNumber: 'asc' },
    });
    expect(all.map((v) => [v.versionNumber, v.status])).toEqual([
      [1, 'PUBLISHED'],
      [2, 'DRAFT'],
    ]);
  });

  it('publishes a draft exactly once under concurrent requests', async () => {
    const a = await admin();
    const id = await draftOf('FIRST_LIGHT_LICENCE');
    const results = await Promise.allSettled(
      [1, 2].map(() =>
        versions.publish(a, id, { ...ACK, changeSummary: 'Initial' }, META),
      ),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(
      await prisma.platformAuditLog.count({
        where: { action: 'REGULATORY_VERSION_PUBLISHED', targetId: id },
      }),
    ).toBe(1);
  });

  it('keeps published configuration immutable in the database itself', async () => {
    const a = await admin();
    const id = await draftOf('FIRST_LIGHT_LICENCE');
    await versions.publish(a, id, { ...ACK, changeSummary: 'Initial' }, META);

    await expect(
      prisma.licenceApplicationTypeVersion.update({
        where: { id },
        data: { instructions: 'changed' },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.applicationTypeStageRequirement.updateMany({
        where: { versionId: id },
        data: { applicability: StageApplicability.EXEMPT },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.applicationTypeVehicleClass.deleteMany({
        where: { versionId: id },
      }),
    ).rejects.toThrow();
    // Rule class scopes reach their version through the rule.
    const heavy = await draftOf('FIRST_HEAVY_LICENCE');
    await versions.publish(
      a,
      heavy,
      { ...ACK, changeSummary: 'Initial' },
      META,
    );
    await expect(
      prisma.applicationTypeEligibilityRuleVehicleClass.deleteMany({}),
    ).rejects.toThrow();
    await expect(
      prisma.applicationTypeEligibilityRule.create({
        data: {
          versionId: id,
          code: 'LATE_ADDITION',
          title: 'Late',
          ruleType: 'INFORMATIONAL',
          parameters: {},
          evaluationPoint: 'REGISTRATION',
          requiresAcknowledgement: false,
          sortOrder: 99,
        },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.licenceApplicationTypeVersion.delete({ where: { id } }),
    ).rejects.toThrow();

    // Retirement is the one permitted change.
    await versions.retire(a, id, META);
    expect(
      (
        await prisma.licenceApplicationTypeVersion.findUniqueOrThrow({
          where: { id },
        })
      ).status,
    ).toBe('RETIRED');
  });

  it('keeps retired versions immutable and drafts from skipping publication', async () => {
    const a = await admin();
    const id = await draftOf('FIRST_LIGHT_LICENCE');
    const lightDraft = await draftOf('EXTEND_LIGHT_CLASS');

    // A draft cannot jump to RETIRED (no publication metadata).
    await expect(
      prisma.licenceApplicationTypeVersion.update({
        where: { id: lightDraft },
        data: { status: 'RETIRED', retiredAt: new Date(), retiredById: a.id },
      }),
    ).rejects.toThrow();

    await versions.publish(a, id, { ...ACK, changeSummary: 'Initial' }, META);
    // A draft's row cannot be moved into a published version.
    const draftStage =
      await prisma.applicationTypeStageRequirement.findFirstOrThrow({
        where: { versionId: lightDraft, stageType: 'LICENCE_ISSUANCE' },
      });
    await prisma.applicationTypeStageRequirement.delete({
      where: {
        id: (
          await prisma.applicationTypeStageRequirement.findFirstOrThrow({
            where: { versionId: lightDraft, stageType: 'MEDICAL_ASSESSMENT' },
          })
        ).id,
      },
    });
    await expect(
      prisma.applicationTypeStageRequirement.update({
        where: { id: draftStage.id },
        data: { versionId: id, stageType: 'MEDICAL_ASSESSMENT' },
      }),
    ).rejects.toThrow();

    await versions.retire(a, id, META);
    // Retired is final: no un-retiring, no edits.
    await expect(
      prisma.licenceApplicationTypeVersion.update({
        where: { id },
        data: { status: 'PUBLISHED', retiredAt: null, retiredById: null },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.licenceApplicationTypeVersion.update({
        where: { id },
        data: { changeSummary: 'rewritten' },
      }),
    ).rejects.toThrow();
    await expect(versions.retire(a, id, META)).rejects.toMatchObject({
      code: 'REGULATORY_VERSION_NOT_PUBLISHED',
    });
  });

  it('resolves the version in force by effective date, without falling back after retirement', async () => {
    const a = await admin();
    const typeId = await applicationTypeId(prisma, 'FIRST_LIGHT_LICENCE');
    const v1 = await draftOf('FIRST_LIGHT_LICENCE');
    const now = new Date();

    expect(await reader.applicableVersion(typeId, now)).toBeNull();
    await versions.publish(a, v1, { ...ACK, changeSummary: 'Initial' }, META);
    expect((await reader.applicableVersion(typeId, new Date()))?.id).toBe(v1);

    // A future version does not apply early.
    const v2 = await versions.createDraft(
      a,
      typeId,
      { cloneFromVersionId: v1 },
      META,
    );
    const later = new Date(Date.now() + 24 * HOUR);
    await versions.publish(
      a,
      v2.id,
      { ...ACK, changeSummary: 'Next', effectiveFrom: later },
      META,
    );
    expect((await reader.applicableVersion(typeId, new Date()))?.id).toBe(v1);
    expect(
      (await reader.applicableVersion(typeId, new Date(later.getTime() + HOUR)))
        ?.id,
    ).toBe(v2.id);

    // Retiring the scheduled version cancels it: v1 stays in force after.
    await versions.retire(a, v2.id, META);
    expect(
      (await reader.applicableVersion(typeId, new Date(later.getTime() + HOUR)))
        ?.id,
    ).toBe(v1);

    // Retiring the version in force withdraws the type (no fallback).
    await versions.retire(a, v1, META);
    expect(await reader.applicableVersion(typeId, new Date())).toBeNull();
    expect(
      (await reader.availableTypes(new Date())).map((t) => t.type.code),
    ).not.toContain('FIRST_LIGHT_LICENCE');
  });

  it('takes effect in order: a new version must start after the latest one', async () => {
    const a = await admin();
    const typeId = await applicationTypeId(prisma, 'FIRST_LIGHT_LICENCE');
    const v1 = await draftOf('FIRST_LIGHT_LICENCE');
    const later = new Date(Date.now() + 48 * HOUR);
    await versions.publish(
      a,
      v1,
      { ...ACK, changeSummary: 'Initial', effectiveFrom: later },
      META,
    );
    const v2 = await versions.createDraft(
      a,
      typeId,
      { cloneFromVersionId: v1 },
      META,
    );
    await expect(
      versions.publish(
        a,
        v2.id,
        {
          ...ACK,
          changeSummary: 'Too early',
          effectiveFrom: new Date(Date.now() + HOUR),
        },
        META,
      ),
    ).rejects.toMatchObject({ code: 'REGULATORY_EFFECTIVE_DATE_CONFLICT' });
    await expect(
      versions.publish(
        a,
        v2.id,
        {
          ...ACK,
          changeSummary: 'Past',
          effectiveFrom: new Date(Date.now() - HOUR),
        },
        META,
      ),
    ).rejects.toMatchObject({ code: 'EFFECTIVE_FROM_IN_PAST' });
  });

  it('reads effective dates back exactly from raw SQL (no time-zone shift)', async () => {
    const repo = moduleRef.get<RegulatoryVersionRepository>(
      REGULATORY_VERSION_REPOSITORY,
    );
    const a = await admin();
    const typeId = await applicationTypeId(prisma, 'FIRST_LIGHT_LICENCE');
    const id = await draftOf('FIRST_LIGHT_LICENCE');
    const at = new Date(Date.now() + 5 * HOUR);
    at.setMilliseconds(123);
    await versions.publish(
      a,
      id,
      { ...ACK, changeSummary: 'Initial', effectiveFrom: at },
      META,
    );
    expect(await repo.latestEffectiveFrom(typeId)).toEqual(at);
    expect((await repo.lock(id))?.effectiveFrom).toEqual(at);
    // In force from exactly that instant, not a time-zone offset earlier.
    expect(
      await repo.versionInForce(typeId, new Date(at.getTime() - 1)),
    ).toBeNull();
    expect((await repo.versionInForce(typeId, at))?.id).toBe(id);
  });

  it('clones the whole configuration into a new draft', async () => {
    const a = await admin();
    const typeId = await applicationTypeId(prisma, 'FIRST_HEAVY_LICENCE');
    const v1 = await draftOf('FIRST_HEAVY_LICENCE');
    await versions.publish(a, v1, { ...ACK, changeSummary: 'Initial' }, META);
    const source = await versions.get(v1);
    const copy = await versions.createDraft(
      a,
      typeId,
      { cloneFromVersionId: v1 },
      META,
    );
    expect(copy).toMatchObject({
      versionNumber: 2,
      status: 'DRAFT',
      basedOnVersionId: v1,
      collectsExistingLicence: true,
      instructions: source.instructions,
    });
    const strip = <T extends { id: string }>(rows: T[]) =>
      rows.map(({ id: _id, ...rest }) => rest);
    expect(strip(copy.documentRequirements)).toEqual(
      strip(source.documentRequirements),
    );
    expect(strip(copy.stageRequirements)).toEqual(
      strip(source.stageRequirements),
    );
    expect(strip(copy.eligibilityRules)).toEqual(
      strip(source.eligibilityRules),
    );
    expect(copy.vehicleClasses).toEqual(source.vehicleClasses);
    expect(
      copy.stageRequirements.find(
        (s) => s.stageType === ApplicationStageType.PRACTICAL_TEST,
      )?.scope,
    ).toBe('VEHICLE_CLASS');
  });
});
