import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../../src/app.module.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import {
  PlanLimitCode,
  PlatformRole,
} from '../../src/generated/prisma/enums.js';
import { createTestPrisma, resetDatabase } from '../support/database.js';
import { createPlatformAdmin } from '../support/platform-fixtures.js';
import {
  applicationTypeId,
  publishSeededVersions,
} from '../support/regulatory-fixtures.js';
import {
  createPlanPrice,
  createPricePlan,
} from '../support/tenancy-fixtures.js';

const ADMIN_PASSWORD = 'Fixture-Password-1';
const TEMP = 'Owner-Temp-Pass-1';
const REAL = 'Owner-Real-Pass-1';

const GRADE_C_LICENCE = {
  licenceNumber: 'DS/WP/0042',
  grade: 'A',
  issuedOn: '2026-01-15',
  expiresOn: '2028-01-14',
};

const person = (nicNumber: string, lastName = 'Perera') => ({
  lastName,
  otherNames: 'Nimal Kumara',
  nameWithInitials: `N. K. ${lastName}`,
  nicNumber,
  dateOfBirth: '1991-08-21',
  gender: 'MALE',
  phone: '0771234567',
  addressLine1: '12 Temple Road',
  city: 'Kandy',
  district: 'KANDY',
});

interface School {
  tenantId: string;
  owner: string;
  mainBranchId: string;
}

describe('Licence application stages, guideline reviews and activation (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let adminToken: string;
  let planPriceId: string;
  let versions: Record<string, string>;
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

  beforeEach(async () => {
    await resetDatabase(prisma);
    const admin = await createPlatformAdmin(prisma, {
      role: PlatformRole.SUPER_ADMIN,
      password: ADMIN_PASSWORD,
    });
    adminToken = (
      await http()
        .post('/platform/auth/login')
        .send({ email: admin.email, password: ADMIN_PASSWORD })
        .expect(200)
    ).body.accessToken;
    const plan = await createPricePlan(prisma, admin.id);
    planPriceId = (await createPlanPrice(prisma, plan.id)).id;
    for (const code of [
      PlanLimitCode.MAX_BRANCHES,
      PlanLimitCode.MAX_STAFF_USERS,
    ]) {
      await prisma.planLimit.create({
        data: { planId: plan.id, code, value: null },
      });
    }
    versions = await publishSeededVersions(prisma);
  });

  function login(dsCode: string, email: string, password: string) {
    return http().post('/tenant/auth/login').send({ dsCode, email, password });
  }

  async function firstLogin(dsCode: string, email: string): Promise<string> {
    const first = await login(dsCode, email, TEMP).expect(200);
    await http()
      .post('/tenant/auth/change-password')
      .set(bearer(first.body.accessToken))
      .send({ currentPassword: TEMP, newPassword: REAL })
      .expect(204);
    return (await login(dsCode, email, REAL).expect(200)).body
      .accessToken as string;
  }

  async function onboard(dsCode: string): Promise<School> {
    const created = await http()
      .post('/platform/tenants')
      .set(bearer(adminToken))
      .send({
        tenant: {
          dsCode,
          name: `School ${dsCode}`,
          displayName: `School ${dsCode}`,
          address: '12 Galle Road, Colombo 03',
          district: 'COLOMBO',
          phone: '0112345678',
        },
        subscription: { planPriceId },
        owner: {
          fullName: 'Owner',
          email: 'owner@school.lk',
          phone: '0771234567',
          nic: '199012345678',
          temporaryPassword: TEMP,
        },
      })
      .expect(201);
    const owner = await firstLogin(dsCode, 'owner@school.lk');
    const me = await http().get('/tenant/auth/me').set(bearer(owner));
    const mainBranchId = me.body.user.defaultBranchId as string;
    await http()
      .post(`/tenant/branches/${mainBranchId}/licence`)
      .set(bearer(owner))
      .send(GRADE_C_LICENCE)
      .expect(201);
    return { tenantId: created.body.id as string, owner, mainBranchId };
  }

  async function staff(
    dsCode: string,
    school: School,
    role: string,
  ): Promise<string> {
    const email = `${role.toLowerCase()}@school.lk`;
    await http()
      .post('/tenant/staff')
      .set(bearer(school.owner))
      .send({
        fullName: `The ${role}`,
        temporaryPassword: TEMP,
        email,
        role,
        branchAccess: 'SELECTED',
        branchIds: [school.mainBranchId],
        defaultBranchId: school.mainBranchId,
      })
      .expect(201);
    return firstLogin(dsCode, email);
  }

  async function customer(
    s: School,
    nic: string,
    extra: object = {},
  ): Promise<string> {
    return (
      await http()
        .post('/tenant/customers')
        .set(bearer(s.owner))
        .set('X-Branch-Id', s.mainBranchId)
        .send({ ...person(nic, `P${nic.slice(-3)}`), heightCm: 172, ...extra })
        .expect(201)
    ).body.customer.id as string;
  }

  const create = (token: string, s: School, body: object) =>
    http()
      .post('/tenant/licence-applications')
      .set(bearer(token))
      .set('X-Branch-Id', s.mainBranchId)
      .send(body);

  const base = (id: string) => `/tenant/licence-applications/${id}`;

  /** A draft of the given type (classes, existing licence) at LKR 25,000. */
  async function open(
    s: School,
    customerId: string,
    type: string,
    vehicleClassCodes: string[],
    existingLicence?: object,
  ) {
    const body = {
      requestId: crypto.randomUUID(),
      customerId,
      applicationTypeId: await applicationTypeId(prisma, type),
      expectedVersionId: versions[type],
      vehicleClassCodes,
      packagePrice: { amount: '25000' },
      ...(existingLicence ? { existingLicence } : {}),
    };
    return (await create(s.owner, s, body).expect(201)).body.application;
  }

  const stagesOf = async (token: string, id: string) =>
    (
      await http()
        .get(`${base(id)}/stages`)
        .set(bearer(token))
        .expect(200)
    ).body.items as {
      id: string;
      stageType: string;
      vehicleClass: { code: string; status: string } | null;
      configuredApplicability: string;
      resolvedApplicability: string | null;
      applicability: string;
      needsDetermination: boolean;
      progressStatus: string;
      determinations: { kind: string; resolvedApplicability: string | null }[];
    }[];

  const stage = (
    stages: Awaited<ReturnType<typeof stagesOf>>,
    type: string,
    classCode?: string,
  ) =>
    stages.find(
      (st) =>
        st.stageType === type &&
        (classCode ? st.vehicleClass?.code === classCode : !st.vehicleClass),
    )!;

  const determine = (id: string, stageId: string, body: object) =>
    http()
      .post(`${base(id)}/stages/${stageId}/determination`)
      .set(bearer(s0.owner))
      .send(body);

  let s0: School;

  const review = async (token: string, id: string) =>
    (
      await http()
        .get(`${base(id)}/eligibility`)
        .set(bearer(token))
        .expect(200)
    ).body as {
      acknowledgementsMissing: number;
      items: {
        rule: { id: string; code: string };
        scope: { key: string; vehicleClass: { code: string } | null };
        outcome: string;
        observed: Record<string, unknown> | null;
        referenceDate: string | null;
        earliestDate: string | null;
        requiresAcknowledgement: boolean;
        fingerprint: string;
        acknowledgement: { status: string };
      }[];
    };

  const acknowledge = (
    token: string,
    id: string,
    items: {
      rule: { id: string };
      scope: { key: string };
      fingerprint: string;
    }[],
  ) =>
    http()
      .post(`${base(id)}/eligibility/acknowledgements`)
      .set(bearer(token))
      .send({
        items: items.map((i) => ({
          ruleId: i.rule.id,
          scopeKey: i.scope.key,
          fingerprint: i.fingerprint,
        })),
        notes: 'Reviewed with the applicant',
      });

  /** Gives the customer a profile photo and refreshes the snapshot. */
  async function addPhoto(
    s: School,
    customerId: string,
    applicationId: string,
  ) {
    const fileId = crypto.randomUUID();
    const owner = await prisma.tenantUser.findFirstOrThrow({
      where: { tenantId: s.tenantId, role: 'OWNER' },
    });
    await prisma.storedFile.create({
      data: {
        id: fileId,
        tenantId: s.tenantId,
        purpose: 'CUSTOMER_PHOTO',
        contentType: 'image/jpeg',
        sizeBytes: 1000,
        originalFileName: 'me.jpg',
        status: 'AVAILABLE',
        availableAt: new Date(),
        storageKey: `tenants/${s.tenantId}/files/${fileId}/x`,
        uploadedByTenantUserId: owner.id,
      },
    });
    await prisma.customer.update({
      where: { id: customerId },
      data: { profilePhotoFileId: fileId },
    });
    await http()
      .post(`${base(applicationId)}/refresh-applicant-snapshot`)
      .set(bearer(s.owner))
      .expect(200);
  }

  it('generates stages per application and class, and records DMT determinations for conditional ones', async () => {
    s0 = await onboard('DS301');
    const instructor = await staff('DS301', s0, 'INSTRUCTOR');

    // First light: shared stages once, practical stages per class.
    const light = await open(
      s0,
      await customer(s0, '199112345601'),
      'FIRST_LIGHT_LICENCE',
      ['A', 'B'],
    );
    const lightStages = await stagesOf(instructor, light.id);
    expect(
      lightStages.map(
        (st) =>
          `${st.stageType}${st.vehicleClass ? `:${st.vehicleClass.code}` : ''}`,
      ),
    ).toEqual([
      'MEDICAL_ASSESSMENT',
      'THEORY_TRAINING',
      'WRITTEN_TEST',
      'LEARNER_PERMIT',
      'PRACTICAL_TRAINING:A',
      'PRACTICAL_TRAINING:B',
      'PRACTICAL_TEST:A',
      'PRACTICAL_TEST:B',
      'LICENCE_ISSUANCE',
    ]);
    expect(stage(lightStages, 'THEORY_TRAINING')).toMatchObject({
      applicability: 'OPTIONAL',
      progressStatus: 'PENDING',
    });
    // A fixed required official stage can't be overridden.
    await determine(light.id, stage(lightStages, 'WRITTEN_TEST').id, {
      applicability: 'EXEMPT',
      notes: 'x',
    })
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe('STAGE_NOT_CONDITIONAL'));

    // Add light: the written test is exempt and theory isn't needed.
    const extend = await open(
      s0,
      await customer(s0, '199112345602'),
      'EXTEND_LIGHT_CLASS',
      ['A'],
      { classes: [{ vehicleClassCode: 'B', firstObtainedAt: '2015-01-01' }] },
    );
    const extendStages = await stagesOf(s0.owner, extend.id);
    expect(stage(extendStages, 'WRITTEN_TEST').applicability).toBe('EXEMPT');
    expect(stage(extendStages, 'THEORY_TRAINING').applicability).toBe('EXEMPT');

    // Add heavy: written test and permit wait for DMT confirmation.
    const heavy = await open(
      s0,
      await customer(s0, '199112345603'),
      'EXTEND_HEAVY_CLASS',
      ['C'],
      { classes: [{ vehicleClassCode: 'C1', firstObtainedAt: '2018-01-01' }] },
    );
    let stages = await stagesOf(s0.owner, heavy.id);
    for (const type of ['THEORY_TRAINING', 'WRITTEN_TEST', 'LEARNER_PERMIT']) {
      expect(stage(stages, type)).toMatchObject({
        applicability: 'CONDITIONAL',
        needsDetermination: true,
      });
    }
    await determine(heavy.id, stage(stages, 'THEORY_TRAINING').id, {
      applicability: 'REQUIRED',
      notes: 'x',
    })
      .expect(409)
      .expect(({ body }) =>
        expect(body.code).toBe('STAGE_FOLLOWS_WRITTEN_TEST'),
      );
    await determine(heavy.id, stage(stages, 'WRITTEN_TEST').id, {
      applicability: 'REQUIRED',
    }).expect(400);
    await determine(heavy.id, stage(stages, 'WRITTEN_TEST').id, {
      applicability: 'REQUIRED',
      notes: 'DMT Werahera counter, 8 Dec, ref 77',
    }).expect(200);
    await determine(heavy.id, stage(stages, 'LEARNER_PERMIT').id, {
      applicability: 'EXEMPT',
      notes: 'DMT: permit not needed for C',
    }).expect(200);
    stages = await stagesOf(s0.owner, heavy.id);
    expect(stage(stages, 'WRITTEN_TEST')).toMatchObject({
      resolvedApplicability: 'REQUIRED',
      applicability: 'REQUIRED',
      needsDetermination: false,
      determinations: [
        { kind: 'CONFIRMED', resolvedApplicability: 'REQUIRED' },
      ],
    });
    // Theory follows: offered when the written test is required.
    expect(stage(stages, 'THEORY_TRAINING')).toMatchObject({
      applicability: 'OPTIONAL',
      determinations: [
        { kind: 'FOLLOWED_WRITTEN_TEST', resolvedApplicability: 'OPTIONAL' },
      ],
    });
    // Instructors can't determine.
    await http()
      .post(
        `${base(heavy.id)}/stages/${stage(stages, 'WRITTEN_TEST').id}/determination`,
      )
      .set(bearer(instructor))
      .send({ applicability: 'EXEMPT', notes: 'x' })
      .expect(403);

    // A class change sends the confirmations back for review.
    const { financialSequence } = (
      await http().get(base(heavy.id)).set(bearer(s0.owner)).expect(200)
    ).body.application;
    await http()
      .post(`${base(heavy.id)}/class-amendments`)
      .set(bearer(s0.owner))
      .send({
        expectedFinancialSequence: financialSequence,
        add: ['D'],
        reason: 'Customer also wants D',
        price: { newAmount: '40000' },
      })
      .expect(201);
    stages = await stagesOf(s0.owner, heavy.id);
    expect(stage(stages, 'WRITTEN_TEST')).toMatchObject({
      needsDetermination: true,
      applicability: 'CONDITIONAL',
      determinations: [
        { kind: 'CONFIRMED', resolvedApplicability: 'REQUIRED' },
        { kind: 'RESET', resolvedApplicability: null },
      ],
    });
    expect(stage(stages, 'THEORY_TRAINING').needsDetermination).toBe(true);
    expect(stage(stages, 'LEARNER_PERMIT').needsDetermination).toBe(true);
    expect(stage(stages, 'PRACTICAL_TEST', 'D')).toBeDefined();
    // ...and staff confirm again straight away.
    await determine(heavy.id, stage(stages, 'WRITTEN_TEST').id, {
      applicability: 'EXEMPT',
      notes: 'DMT: exempt for C and D',
    }).expect(200);
    stages = await stagesOf(s0.owner, heavy.id);
    expect(stage(stages, 'THEORY_TRAINING').applicability).toBe('EXEMPT');
  });

  it('evaluates guidelines from the case and keeps reviews current until their facts change', async () => {
    s0 = await onboard('DS302');
    const desk = await staff('DS302', s0, 'FRONT_DESK');
    const instructor = await staff('DS302', s0, 'INSTRUCTOR');
    const customerId = await customer(s0, '199112345611');
    const app = await open(s0, customerId, 'FIRST_HEAVY_LICENCE', ['C1'], {
      licenceNumber: 'B7654321',
      classes: [{ vehicleClassCode: 'B', firstObtainedAt: '2025-06-10' }],
    });

    await http()
      .get(`${base(app.id)}/eligibility`)
      .set(bearer(instructor))
      .expect(403);
    let r = await review(desk, app.id);
    const byCode = (code: string) => r.items.find((i) => i.rule.code === code)!;
    expect(r.items.map((i) => [i.rule.code, i.scope.key, i.outcome])).toEqual([
      ['EXISTING_LICENCE', 'application', 'MET'],
      ['QUALIFYING_LIGHT_CLASS', 'application', 'MET'],
      ['LIGHT_HOLDING_24M', 'application', 'UNKNOWN'],
      ['AGE_WRITTEN_TEST', 'application', 'NOT_YET_APPLICABLE'],
      ['AGE_PRACTICAL_TEST', 'application', 'NOT_YET_APPLICABLE'],
      ['PERMIT_HOLDING', 'application', 'NOT_YET_APPLICABLE'],
      ['PERMIT_VALIDITY', 'application', 'NOT_YET_APPLICABLE'],
      // Only the requested C1 is checked; the C/D height rule doesn't apply.
      ['HEIGHT_C1_D1', expect.stringMatching(/^class:/), 'MET'],
      ['MEDICAL_RECENCY', 'application', 'NOT_YET_APPLICABLE'],
    ]);
    expect(byCode('LIGHT_HOLDING_24M').earliestDate).toBe('2027-06-10');
    expect(byCode('AGE_PRACTICAL_TEST').earliestDate).toBe('2012-08-21');
    expect(byCode('HEIGHT_C1_D1')).toMatchObject({
      scope: { vehicleClass: { code: 'C1' } },
      observed: { heightCm: 172 },
    });
    expect(r.acknowledgementsMissing).toBe(8);

    // Acknowledge everything shown; a repeat records nothing new.
    r = (await acknowledge(desk, app.id, r.items).expect(200)).body;
    expect(r.acknowledgementsMissing).toBe(0);
    const count = () =>
      prisma.applicationEligibilityAcknowledgement.count({
        where: { applicationId: app.id },
      });
    expect(await count()).toBe(9);
    await acknowledge(desk, app.id, r.items).expect(200);
    expect(await count()).toBe(9);

    // The DMT date makes the holding rule definite: only it goes stale.
    const before = byCode('LIGHT_HOLDING_24M');
    await http()
      .put(`${base(app.id)}/dmt-application-date`)
      .set(bearer(desk))
      .send({ date: '2026-12-01' })
      .expect(200);
    r = await review(desk, app.id);
    expect(byCode('LIGHT_HOLDING_24M')).toMatchObject({
      outcome: 'NOT_MET',
      referenceDate: '2026-12-01',
      observed: { qualifyingSince: '2025-06-10', monthsHeld: 17 },
      acknowledgement: { status: 'STALE' },
    });
    expect(r.acknowledgementsMissing).toBe(1);
    expect(byCode('HEIGHT_C1_D1').acknowledgement.status).toBe('CURRENT');

    // Unrelated customer changes (phone) don't make reviews stale.
    await http()
      .patch(`/tenant/customers/${customerId}`)
      .set(bearer(desk))
      .send({ phone: '0779999999' })
      .expect(200);
    await http()
      .post(`${base(app.id)}/refresh-applicant-snapshot`)
      .set(bearer(desk))
      .expect(200);
    expect((await review(desk, app.id)).acknowledgementsMissing).toBe(1);

    // Acknowledging what was shown before the change is refused, whole.
    const stale = await acknowledge(desk, app.id, [
      before,
      byCode('HEIGHT_C1_D1'),
    ]).expect(409);
    expect(stale.body).toMatchObject({
      code: 'ELIGIBILITY_REVIEW_STALE',
      details: {
        stale: [{ ruleId: before.rule.id, scopeKey: 'application' }],
      },
    });
    expect(await count()).toBe(9);
    await acknowledge(desk, app.id, [byCode('LIGHT_HOLDING_24M')]).expect(200);
    expect((await review(desk, app.id)).acknowledgementsMissing).toBe(0);

    // A rule from another version can't be acknowledged here.
    const foreign =
      await prisma.applicationTypeEligibilityRule.findFirstOrThrow({
        where: { versionId: versions.FIRST_LIGHT_LICENCE },
      });
    await http()
      .post(`${base(app.id)}/eligibility/acknowledgements`)
      .set(bearer(desk))
      .send({
        items: [
          {
            ruleId: foreign.id,
            scopeKey: 'application',
            fingerprint: 'a'.repeat(64),
          },
        ],
      })
      .expect(404)
      .expect(({ body }) =>
        expect(body.code).toBe('ELIGIBILITY_RULE_NOT_FOUND'),
      );

    // The history keeps both reviews of the holding rule, with evidence.
    const history = (
      await http()
        .get(`${base(app.id)}/eligibility/acknowledgements`)
        .set(bearer(desk))
        .expect(200)
    ).body.items.filter(
      (h: { rule: { code: string } }) => h.rule.code === 'LIGHT_HOLDING_24M',
    );
    expect(history).toEqual([
      expect.objectContaining({
        outcome: 'NOT_MET',
        evaluatedForDate: '2026-12-01',
        evidence: expect.objectContaining({
          expected: { months: 24, qualifyingClassCodes: ['B', 'B1'] },
          observed: { qualifyingSince: '2025-06-10', monthsHeld: 17 },
        }),
        acknowledgedBy: expect.objectContaining({ fullName: 'The FRONT_DESK' }),
      }),
      expect.objectContaining({ outcome: 'UNKNOWN' }),
    ]);
    expect(JSON.stringify(history)).not.toContain('1991-08-21');
  });

  it('makes only the affected reviews stale and resets DMT confirmations when their facts change', async () => {
    s0 = await onboard('DS305');
    const customerId = await customer(s0, '199112345631');
    const app = await open(s0, customerId, 'FIRST_HEAVY_LICENCE', ['C1'], {
      classes: [{ vehicleClassCode: 'B', firstObtainedAt: '2020-01-10' }],
    });
    let r = await review(s0.owner, app.id);
    await acknowledge(s0.owner, app.id, r.items).expect(200);
    const statuses = async () =>
      Object.fromEntries(
        (await review(s0.owner, app.id)).items.map((i) => [
          i.rule.code,
          i.acknowledgement.status,
        ]),
      );

    // Height drops below the C1 guideline: only the height review.
    await http()
      .patch(`/tenant/customers/${customerId}`)
      .set(bearer(s0.owner))
      .send({ heightCm: 146 })
      .expect(200);
    await http()
      .post(`${base(app.id)}/refresh-applicant-snapshot`)
      .set(bearer(s0.owner))
      .expect(200);
    let now = await statuses();
    expect(Object.entries(now).filter(([, v]) => v === 'STALE')).toEqual([
      ['HEIGHT_C1_D1', 'STALE'],
    ]);

    // A different date of birth: only the age reviews.
    r = await review(s0.owner, app.id);
    await acknowledge(s0.owner, app.id, r.items).expect(200);
    await http()
      .patch(`/tenant/customers/${customerId}`)
      .set(bearer(s0.owner))
      .send({ dateOfBirth: '1992-08-21' })
      .expect(200);
    await http()
      .post(`${base(app.id)}/refresh-applicant-snapshot`)
      .set(bearer(s0.owner))
      .expect(200);
    now = await statuses();
    expect(
      Object.entries(now)
        .filter(([, v]) => v === 'STALE')
        .map(([k]) => k)
        .sort(),
    ).toEqual(['AGE_PRACTICAL_TEST', 'AGE_WRITTEN_TEST']);

    // A corrected first-obtained date: only the holding-period review.
    r = await review(s0.owner, app.id);
    await acknowledge(s0.owner, app.id, r.items).expect(200);
    await http()
      .patch(base(app.id))
      .set(bearer(s0.owner))
      .send({
        existingLicence: {
          classes: [{ vehicleClassCode: 'B', firstObtainedAt: '2021-03-01' }],
        },
      })
      .expect(200);
    now = await statuses();
    expect(Object.entries(now).filter(([, v]) => v === 'STALE')).toEqual([
      ['LIGHT_HOLDING_24M', 'STALE'],
    ]);

    // Add heavy: editing the held classes sends DMT confirmations back.
    const heavy = await open(
      s0,
      await customer(s0, '199112345632'),
      'EXTEND_HEAVY_CLASS',
      ['C'],
      { classes: [{ vehicleClassCode: 'C1', firstObtainedAt: '2018-01-01' }] },
    );
    let stages = await stagesOf(s0.owner, heavy.id);
    const written = stage(stages, 'WRITTEN_TEST');
    await determine(heavy.id, written.id, {
      applicability: 'EXEMPT',
      notes: 'DMT: exempt',
    }).expect(200);
    // The same decision again changes nothing.
    await determine(heavy.id, written.id, {
      applicability: 'EXEMPT',
      notes: 'DMT: exempt',
    }).expect(200);
    stages = await stagesOf(s0.owner, heavy.id);
    expect(stage(stages, 'WRITTEN_TEST').determinations).toHaveLength(1);
    // Another application's stage id isn't found here.
    await determine(
      heavy.id,
      stage(await stagesOf(s0.owner, app.id), 'WRITTEN_TEST').id,
      {
        applicability: 'EXEMPT',
        notes: 'x',
      },
    )
      .expect(404)
      .expect(({ body }) =>
        expect(body.code).toBe('APPLICATION_STAGE_NOT_FOUND'),
      );
    await http()
      .patch(base(heavy.id))
      .set(bearer(s0.owner))
      .send({
        existingLicence: {
          classes: [
            { vehicleClassCode: 'C1', firstObtainedAt: '2018-01-01' },
            { vehicleClassCode: 'D1', firstObtainedAt: '2019-01-01' },
          ],
        },
      })
      .expect(200);
    stages = await stagesOf(s0.owner, heavy.id);
    expect(stage(stages, 'WRITTEN_TEST')).toMatchObject({
      needsDetermination: true,
      determinations: [
        { kind: 'CONFIRMED' },
        { kind: 'RESET', resolvedApplicability: null },
      ],
    });
    expect(stage(stages, 'THEORY_TRAINING').needsDetermination).toBe(true);
  });

  it("keeps another branch's staff out of every stage, review and lifecycle route", async () => {
    s0 = await onboard('DS306');
    const app = await open(
      s0,
      await customer(s0, '199112345641'),
      'FIRST_LIGHT_LICENCE',
      ['B'],
    );
    const stageId = (await stagesOf(s0.owner, app.id))[0]!.id;
    const kandy = (
      await http()
        .post('/tenant/branches')
        .set(bearer(s0.owner))
        .send({
          name: 'Kandy',
          address: '5 Peradeniya Road',
          district: 'KANDY',
          phone: '0812223333',
        })
        .expect(201)
    ).body.id as string;
    await http()
      .post('/tenant/staff')
      .set(bearer(s0.owner))
      .send({
        fullName: 'Kandy desk',
        temporaryPassword: TEMP,
        email: 'kandy.desk@school.lk',
        role: 'FRONT_DESK',
        branchAccess: 'SELECTED',
        branchIds: [kandy],
        defaultBranchId: kandy,
      })
      .expect(201);
    const kandyDesk = await firstLogin('DS306', 'kandy.desk@school.lk');
    const calls = [
      () => http().get(`${base(app.id)}/stages`),
      () =>
        http()
          .post(`${base(app.id)}/stages/${stageId}/determination`)
          .send({ applicability: 'EXEMPT', notes: 'x' }),
      () => http().get(`${base(app.id)}/eligibility`),
      () => http().get(`${base(app.id)}/eligibility/acknowledgements`),
      () =>
        http()
          .post(`${base(app.id)}/eligibility/acknowledgements`)
          .send({
            items: [
              {
                ruleId: crypto.randomUUID(),
                scopeKey: 'application',
                fingerprint: 'a'.repeat(64),
              },
            ],
          }),
      () => http().post(`${base(app.id)}/activate`),
      () =>
        http()
          .post(`${base(app.id)}/hold`)
          .send({ reason: 'x' }),
      () => http().post(`${base(app.id)}/resume`),
    ];
    for (const call of calls) {
      await call()
        .set(bearer(kandyDesk))
        .set('X-Branch-Id', kandy)
        .expect(404)
        .expect(({ body }) => expect(body.code).toBe('APPLICATION_NOT_FOUND'));
    }
  });

  it('activates a reviewed draft with a photo, then holds and resumes it', async () => {
    s0 = await onboard('DS303');
    const instructor = await staff('DS303', s0, 'INSTRUCTOR');
    const customerId = await customer(s0, '199112345621');
    const app = await open(s0, customerId, 'FIRST_LIGHT_LICENCE', ['B']);
    const activate = (token = s0.owner) =>
      http()
        .post(`${base(app.id)}/activate`)
        .set(bearer(token));

    await activate(instructor).expect(403);
    await activate()
      .expect(409)
      .expect(({ body }) =>
        expect(body.code).toBe('APPLICATION_SNAPSHOT_PHOTO_REQUIRED'),
      );
    await addPhoto(s0, customerId, app.id);
    const missing = await activate().expect(409);
    expect(missing.body).toMatchObject({
      code: 'APPLICATION_ACKNOWLEDGEMENT_REQUIRED',
      details: {
        missing: [
          { code: 'AGE_WRITTEN_TEST', status: 'NONE' },
          { code: 'AGE_PRACTICAL_TEST', status: 'NONE' },
          { code: 'PERMIT_HOLDING', status: 'NONE' },
          { code: 'MEDICAL_RECENCY', status: 'NONE' },
        ],
      },
    });
    const r = await review(s0.owner, app.id);
    // Only guidelines needing review must be acknowledged.
    await acknowledge(
      s0.owner,
      app.id,
      r.items.filter((i) => i.requiresAcknowledgement),
    ).expect(200);

    const active = await activate().expect(200);
    expect(active.body.application).toMatchObject({
      status: 'ACTIVE',
      activatedAt: expect.any(String),
      applicantSnapshot: { lockedAt: expect.any(String) },
    });
    await activate()
      .expect(409)
      .expect(({ body }) =>
        expect(body.code).toBe('INVALID_APPLICATION_TRANSITION'),
      );
    // The snapshot is frozen now.
    await http()
      .post(`${base(app.id)}/refresh-applicant-snapshot`)
      .set(bearer(s0.owner))
      .expect(409);

    // Hold (reason required) and resume.
    await http()
      .post(`${base(app.id)}/hold`)
      .set(bearer(s0.owner))
      .send({ reason: '  ' })
      .expect(400);
    const held = await http()
      .post(`${base(app.id)}/hold`)
      .set(bearer(s0.owner))
      .send({ reason: 'Customer abroad until March' })
      .expect(200);
    expect(held.body.application).toMatchObject({
      status: 'ON_HOLD',
      heldAt: expect.any(String),
      holdReason: 'Customer abroad until March',
    });
    await http()
      .post(`${base(app.id)}/hold`)
      .set(bearer(s0.owner))
      .send({ reason: 'x' })
      .expect(409);
    const resumed = await http()
      .post(`${base(app.id)}/resume`)
      .set(bearer(s0.owner))
      .expect(200);
    expect(resumed.body.application).toMatchObject({
      status: 'ACTIVE',
      heldAt: null,
      holdReason: null,
    });

    // A held case can still be closed (the hold ends with it).
    await http()
      .post(`${base(app.id)}/hold`)
      .set(bearer(s0.owner))
      .send({ reason: 'Paused' })
      .expect(200);
    await http()
      .post(`${base(app.id)}/cancel`)
      .set(bearer(s0.owner))
      .send({
        reason: 'Moved away',
        expectedFinancialSequence: resumed.body.application.financialSequence,
        financialDisposition: 'WAIVE_OUTSTANDING',
        financialReason: 'Nothing was delivered',
      })
      .expect(200)
      .expect(({ body }) =>
        expect(body.application).toMatchObject({
          status: 'CANCELLED',
          heldAt: null,
        }),
      );
    expect(
      (
        await prisma.tenantAuditLog.findMany({
          where: {
            targetId: app.id,
            action: {
              in: [
                'LICENCE_APPLICATION_ACTIVATED',
                'LICENCE_APPLICATION_HELD',
                'LICENCE_APPLICATION_RESUMED',
              ],
            },
          },
        })
      )
        .map((a) => a.action)
        .sort(),
    ).toEqual([
      'LICENCE_APPLICATION_ACTIVATED',
      'LICENCE_APPLICATION_HELD',
      'LICENCE_APPLICATION_HELD',
      'LICENCE_APPLICATION_RESUMED',
    ]);

    // Another school can't reach any of it.
    const other = await onboard('DS304');
    await http()
      .get(`${base(app.id)}/stages`)
      .set(bearer(other.owner))
      .expect(404);
    await http()
      .get(`${base(app.id)}/eligibility`)
      .set(bearer(other.owner))
      .expect(404);
    await http()
      .post(`${base(app.id)}/activate`)
      .set(bearer(other.owner))
      .expect(404);
  });
});
