import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../../src/app.module.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { PlatformRole } from '../../src/generated/prisma/enums.js';
import { createTestPrisma, resetDatabase } from '../support/database.js';
import { createPlatformAdmin } from '../support/platform-fixtures.js';

const PASSWORD = 'Fixture-Password-1';

describe('Platform regulatory configuration (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  const http = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  beforeAll(async () => {
    prisma = createTestPrisma();
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  beforeEach(() => resetDatabase(prisma));

  async function tokenFor(role: PlatformRole): Promise<string> {
    const admin = await createPlatformAdmin(prisma, {
      role,
      password: PASSWORD,
    });
    return (
      await http()
        .post('/platform/auth/login')
        .send({ email: admin.email, password: PASSWORD })
        .expect(200)
    ).body.accessToken as string;
  }

  async function typeByCode(token: string, code: string) {
    const list = await http()
      .get('/platform/regulatory/application-types')
      .set(bearer(token))
      .expect(200);
    return (
      list.body.items as {
        id: string;
        code: string;
        draftVersionId: string | null;
      }[]
    ).find((t) => t.code === code)!;
  }

  it('enforces the regulatory permissions per platform role', async () => {
    const support = await tokenFor(PlatformRole.SUPPORT);
    const operations = await tokenFor(PlatformRole.OPERATIONS_ADMIN);
    const billing = await tokenFor(PlatformRole.BILLING_ADMIN);

    await http()
      .get('/platform/regulatory/application-types')
      .set(bearer(billing))
      .expect(403);
    const listed = await http()
      .get('/platform/regulatory/application-types')
      .set(bearer(support))
      .expect(200);
    expect(listed.body.items).toHaveLength(4);
    await http()
      .post('/platform/regulatory/application-types')
      .set(bearer(support))
      .send({ code: 'NEW_TYPE', name: 'New' })
      .expect(403);

    // Operations edits drafts but cannot publish.
    const firstLight = await typeByCode(operations, 'FIRST_LIGHT_LICENCE');
    await http()
      .patch(`/platform/regulatory/versions/${firstLight.draftVersionId}`)
      .set(bearer(operations))
      .send({ instructions: 'Reviewed by operations' })
      .expect(200);
    await http()
      .post(
        `/platform/regulatory/versions/${firstLight.draftVersionId}/publish`,
      )
      .set(bearer(operations))
      .send({ changeSummary: 'Initial' })
      .expect(403);
  });

  it('reviews, publishes, clones and republishes a version with a full audit trail', async () => {
    const token = await tokenFor(PlatformRole.SUPER_ADMIN);
    const metadata = await http()
      .get('/platform/regulatory/metadata')
      .set(bearer(token))
      .expect(200);
    expect(
      (metadata.body.vehicleClasses as { code: string }[]).map((c) => c.code),
    ).toEqual([
      'A1',
      'A',
      'B1',
      'B',
      'C1',
      'C',
      'CE',
      'D1',
      'D',
      'DE',
      'G1',
      'G',
      'J',
    ]);
    expect(metadata.body.stageTypes).toContainEqual({
      stageType: 'PRACTICAL_TEST',
      label: 'Practical test',
      scope: 'VEHICLE_CLASS',
      kind: 'OFFICIAL',
      applicabilities: ['REQUIRED', 'EXEMPT', 'CONDITIONAL'],
    });
    expect(metadata.body.ruleTypes).toContainEqual(
      expect.objectContaining({
        ruleType: 'MINIMUM_HEIGHT',
        evaluationPoints: ['REGISTRATION', 'MEDICAL_ASSESSMENT'],
      }),
    );

    const type = await typeByCode(token, 'FIRST_LIGHT_LICENCE');
    expect(type).toMatchObject({ versionInForce: null });
    const v1 = type.draftVersionId!;

    expect(
      (
        await http()
          .post(`/platform/regulatory/versions/${v1}/validate`)
          .set(bearer(token))
          .expect(200)
      ).body,
    ).toEqual({ publishable: true, issues: [] });

    await http()
      .post(`/platform/regulatory/versions/${v1}/publish`)
      .set(bearer(token))
      .send({ changeSummary: '  ' })
      .expect(400);
    // The seed's open research notes must be acknowledged explicitly.
    const unacknowledged = await http()
      .post(`/platform/regulatory/versions/${v1}/publish`)
      .set(bearer(token))
      .send({ changeSummary: 'Initial reviewed configuration' })
      .expect(409);
    expect(unacknowledged.body).toMatchObject({
      code: 'VERIFICATION_NOTES_NOT_ACKNOWLEDGED',
      details: {
        notes: expect.arrayContaining([
          expect.objectContaining({ ref: 'VERSION' }),
          expect.objectContaining({ ref: 'MEDICAL_RECENCY' }),
        ]),
      },
    });
    const published = await http()
      .post(`/platform/regulatory/versions/${v1}/publish`)
      .set(bearer(token))
      .send({
        changeSummary: 'Initial reviewed configuration',
        acknowledgeVerificationNotes: true,
      })
      .expect(200);
    expect(published.body).toMatchObject({
      status: 'PUBLISHED',
      changeSummary: 'Initial reviewed configuration',
      publishedBy: { fullName: 'Fixture Admin' },
    });

    // Published versions are immutable.
    const notDraft = await http()
      .put(`/platform/regulatory/versions/${v1}/vehicle-classes`)
      .set(bearer(token))
      .send({ vehicleClassCodes: ['B'] })
      .expect(409);
    expect(notDraft.body.code).toBe('REGULATORY_VERSION_NOT_DRAFT');

    // Clone into version 2 and break it.
    const v2 = await http()
      .post(`/platform/regulatory/application-types/${type.id}/versions`)
      .set(bearer(token))
      .send({ cloneFromVersionId: v1 })
      .expect(201);
    expect(v2.body).toMatchObject({ versionNumber: 2, status: 'DRAFT' });
    const second = await http()
      .post(`/platform/regulatory/application-types/${type.id}/versions`)
      .set(bearer(token))
      .send({})
      .expect(409);
    expect(second.body).toMatchObject({
      code: 'REGULATORY_DRAFT_EXISTS',
      details: { draftVersionId: v2.body.id },
    });

    const v2Id = v2.body.id as string;
    // Official stages can never be optional for the school.
    await http()
      .put(`/platform/regulatory/versions/${v2Id}/stage-requirements`)
      .set(bearer(token))
      .send({
        stages: [{ stageType: 'PRACTICAL_TEST', applicability: 'OPTIONAL' }],
      })
      .expect(400)
      .expect(({ body }) =>
        expect(body.code).toBe('STAGE_APPLICABILITY_NOT_ALLOWED'),
      );
    // Explicit nulls on non-nullable fields are rejected, not a 500.
    await http()
      .patch(`/platform/regulatory/versions/${v2Id}`)
      .set(bearer(token))
      .send({ collectsExistingLicence: null })
      .expect(400);
    await http()
      .put(`/platform/regulatory/versions/${v2Id}/stage-requirements`)
      .set(bearer(token))
      .send({
        stages: [
          { stageType: 'MEDICAL_ASSESSMENT', applicability: 'REQUIRED' },
          { stageType: 'WRITTEN_TEST', applicability: 'REQUIRED' },
          { stageType: 'THEORY_TRAINING', applicability: 'EXEMPT' },
        ],
      })
      .expect(200);
    const invalid = await http()
      .post(`/platform/regulatory/versions/${v2Id}/publish`)
      .set(bearer(token))
      .send({ changeSummary: 'Broken' })
      .expect(409);
    expect(invalid.body.code).toBe('REGULATORY_VERSION_INVALID');
    expect(
      (invalid.body.details.issues as { code: string }[]).map((i) => i.code),
    ).toEqual([
      'STAGE_MISSING',
      'STAGE_MISSING',
      'STAGE_MISSING',
      'STAGE_MISSING',
      'THEORY_DOES_NOT_FOLLOW_WRITTEN_TEST',
    ]);

    // Section edits validate their input immediately.
    const badRule = {
      code: 'age_check',
      title: 'Age',
      ruleType: 'MINIMUM_AGE',
      parameters: { years: 'seventeen' },
      evaluationPoint: 'WRITTEN_TEST',
      requiresAcknowledgement: true,
    };
    const rejected = await http()
      .put(`/platform/regulatory/versions/${v2Id}/eligibility-rules`)
      .set(bearer(token))
      .send({ rules: [badRule] })
      .expect(400);
    expect(rejected.body).toMatchObject({
      code: 'INVALID_RULE_PARAMETERS',
      details: { rule: 'AGE_CHECK' },
    });
    await http()
      .put(`/platform/regulatory/versions/${v2Id}/eligibility-rules`)
      .set(bearer(token))
      .send({
        rules: [
          {
            ...badRule,
            parameters: { years: 17 },
            evaluationPoint: 'MEDICAL_ASSESSMENT',
          },
        ],
      })
      .expect(400)
      .expect(({ body }) =>
        expect(body.code).toBe('RULE_EVALUATION_POINT_NOT_ALLOWED'),
      );
    await http()
      .put(`/platform/regulatory/versions/${v2Id}/vehicle-classes`)
      .set(bearer(token))
      .send({ vehicleClassCodes: ['B', 'XX'] })
      .expect(400)
      .expect(({ body }) => expect(body.code).toBe('UNKNOWN_VEHICLE_CLASS'));

    // Fix and publish for tomorrow.
    await http()
      .put(`/platform/regulatory/versions/${v2Id}/stage-requirements`)
      .set(bearer(token))
      .send({
        stages: [
          'MEDICAL_ASSESSMENT',
          'WRITTEN_TEST',
          'LEARNER_PERMIT',
          'PRACTICAL_TEST',
          'LICENCE_ISSUANCE',
        ]
          .map((stageType) => ({ stageType, applicability: 'REQUIRED' }))
          .concat([
            { stageType: 'THEORY_TRAINING', applicability: 'OPTIONAL' },
            { stageType: 'PRACTICAL_TRAINING', applicability: 'OPTIONAL' },
          ]),
      })
      .expect(200);
    await http()
      .put(`/platform/regulatory/versions/${v2Id}/eligibility-rules`)
      .set(bearer(token))
      .send({ rules: [{ ...badRule, parameters: { years: 17 } }] })
      .expect(200);
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
    const v2Published = await http()
      .post(`/platform/regulatory/versions/${v2Id}/publish`)
      .set(bearer(token))
      .send({
        changeSummary: 'Simplified rules',
        effectiveFrom: tomorrow,
        acknowledgeVerificationNotes: true,
      })
      .expect(200);
    expect(v2Published.body).toMatchObject({
      status: 'PUBLISHED',
      effectiveFrom: tomorrow,
      eligibilityRules: [expect.objectContaining({ code: 'AGE_CHECK' })],
    });

    // Version 1 stays in force until tomorrow.
    const detail = await http()
      .get(`/platform/regulatory/application-types/${type.id}`)
      .set(bearer(token))
      .expect(200);
    expect(detail.body.versionInForce).toMatchObject({ id: v1 });
    expect(
      (detail.body.versions as { versionNumber: number }[]).map(
        (v) => v.versionNumber,
      ),
    ).toEqual([2, 1]);

    const actions = (
      await prisma.platformAuditLog.findMany({
        where: { targetType: 'REGULATORY_VERSION' },
        orderBy: { createdAt: 'asc' },
      })
    ).map((a) => a.action);
    expect(actions).toEqual([
      'REGULATORY_VERSION_PUBLISHED',
      'REGULATORY_VERSION_CREATED',
      'REGULATORY_VERSION_UPDATED',
      'REGULATORY_VERSION_UPDATED',
      'REGULATORY_VERSION_UPDATED',
      'REGULATORY_VERSION_PUBLISHED',
    ]);
    const firstPublish = await prisma.platformAuditLog.findFirstOrThrow({
      where: { action: 'REGULATORY_VERSION_PUBLISHED', targetId: v1 },
    });
    expect(
      (firstPublish.metadata as { acknowledgedVerificationNotes: unknown[] })
        .acknowledgedVerificationNotes.length,
    ).toBeGreaterThan(0);
  });

  it('manages the document type catalogue and blocks inactive types in drafts', async () => {
    const token = await tokenFor(PlatformRole.SUPER_ADMIN);
    const created = await http()
      .post('/platform/regulatory/document-types')
      .set(bearer(token))
      .send({ code: 'police_report', name: 'Police report', sortOrder: 9 })
      .expect(201);
    expect(created.body).toMatchObject({
      code: 'POLICE_REPORT',
      isActive: true,
    });
    await http()
      .post('/platform/regulatory/document-types')
      .set(bearer(token))
      .send({ code: 'POLICE_REPORT', name: 'Again' })
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe('DOCUMENT_TYPE_CODE_TAKEN'));
    await http()
      .patch(`/platform/regulatory/document-types/${created.body.id}`)
      .set(bearer(token))
      .send({ code: 'OTHER' })
      .expect(400);
    for (const body of [{ name: null }, { sortOrder: null }]) {
      await http()
        .patch(`/platform/regulatory/document-types/${created.body.id}`)
        .set(bearer(token))
        .send(body)
        .expect(400);
    }
    await http()
      .post(`/platform/regulatory/document-types/${created.body.id}/deactivate`)
      .set(bearer(token))
      .expect(200)
      .expect(({ body }) => expect(body.isActive).toBe(false));

    const draft = (await typeByCode(token, 'EXTEND_HEAVY_CLASS'))
      .draftVersionId;
    const blocked = await http()
      .put(`/platform/regulatory/versions/${draft}/document-requirements`)
      .set(bearer(token))
      .send({
        requirements: [
          { documentTypeCode: 'IDENTITY_DOCUMENT', isRequired: true },
          { documentTypeCode: 'POLICE_REPORT', isRequired: false },
        ],
      })
      .expect(400);
    expect(blocked.body.code).toBe('DOCUMENT_TYPE_INACTIVE');

    const active = await http()
      .get('/platform/regulatory/document-types?active=true')
      .set(bearer(token))
      .expect(200);
    expect(
      (active.body.items as { code: string }[]).map((d) => d.code),
    ).not.toContain('POLICE_REPORT');
  });

  it('creates new application types without code changes', async () => {
    const token = await tokenFor(PlatformRole.SUPER_ADMIN);
    const created = await http()
      .post('/platform/regulatory/application-types')
      .set(bearer(token))
      .send({ code: 'special_permit', name: 'Special permit' })
      .expect(201);
    expect(created.body).toMatchObject({
      code: 'SPECIAL_PERMIT',
      status: 'ACTIVE',
    });
    const draft = await http()
      .post(
        `/platform/regulatory/application-types/${created.body.id}/versions`,
      )
      .set(bearer(token))
      .send({})
      .expect(201);
    expect(draft.body).toMatchObject({
      versionNumber: 1,
      vehicleClasses: [],
      stageRequirements: [],
    });
    const validation = await http()
      .post(`/platform/regulatory/versions/${draft.body.id}/validate`)
      .set(bearer(token))
      .expect(200);
    expect(validation.body.publishable).toBe(false);

    await http()
      .delete(`/platform/regulatory/versions/${draft.body.id}`)
      .set(bearer(token))
      .expect(204);
    await http()
      .get(`/platform/regulatory/versions/${draft.body.id}`)
      .set(bearer(token))
      .expect(404);
  });
});
