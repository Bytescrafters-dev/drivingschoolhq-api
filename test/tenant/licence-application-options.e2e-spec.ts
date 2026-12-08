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

/** Grade C offers A1, A, B1, B and G. */
const GRADE_C_LICENCE = {
  licenceNumber: 'DS/WP/0042',
  grade: 'C',
  issuedOn: '2026-01-15',
  expiresOn: '2028-01-14',
};

describe('Licence application types and options (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let adminToken: string;
  let planPriceId: string;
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

  async function onboard(dsCode: string) {
    await http()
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
    return { owner, mainBranchId };
  }

  async function staff(
    dsCode: string,
    school: { owner: string; mainBranchId: string },
    role: string,
  ): Promise<string> {
    const email = `${role.toLowerCase()}@school.lk`;
    await http()
      .post('/tenant/staff')
      .set(bearer(school.owner))
      .send({
        fullName: role,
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

  const options = (token: string, branchId: string, typeId: string) =>
    http()
      .get('/tenant/licence-applications/options')
      .set(bearer(token))
      .set('X-Branch-Id', branchId)
      .query({ applicationTypeId: typeId });

  it('offers nothing until a platform admin publishes a configuration', async () => {
    const s = await onboard('DS901');
    const list = await http()
      .get('/tenant/licence-application-types')
      .set(bearer(s.owner))
      .expect(200);
    expect(list.body.items).toEqual([]);
    const typeId = await applicationTypeId(prisma, 'FIRST_LIGHT_LICENCE');
    const res = await options(s.owner, s.mainBranchId, typeId).expect(404);
    expect(res.body.code).toBe('APPLICATION_TYPE_NOT_AVAILABLE');
  });

  it('returns the published configuration with the classes this branch can take', async () => {
    const s = await onboard('DS902');
    const versions = await publishSeededVersions(prisma);

    const list = await http()
      .get('/tenant/licence-application-types')
      .set(bearer(s.owner))
      .expect(200);
    expect((list.body.items as { code: string }[]).map((t) => t.code)).toEqual([
      'FIRST_LIGHT_LICENCE',
      'EXTEND_LIGHT_CLASS',
      'FIRST_HEAVY_LICENCE',
      'EXTEND_HEAVY_CLASS',
    ]);
    expect(list.body.items[0].version).toMatchObject({
      id: versions.FIRST_LIGHT_LICENCE,
      versionNumber: 1,
    });

    const light = await options(
      s.owner,
      s.mainBranchId,
      await applicationTypeId(prisma, 'FIRST_LIGHT_LICENCE'),
    ).expect(200);
    expect(light.body).toMatchObject({
      id: versions.FIRST_LIGHT_LICENCE,
      collectsExistingLicence: false,
      applicationType: { code: 'FIRST_LIGHT_LICENCE' },
    });
    expect(
      (light.body.vehicleClasses as { code: string; available: boolean }[]).map(
        (c) => [c.code, c.available],
      ),
    ).toEqual([
      ['A1', true],
      ['A', true],
      ['B1', true],
      ['B', true],
    ]);
    expect(
      (
        light.body.documentRequirements as { documentType: { code: string } }[]
      ).map((d) => d.documentType.code),
    ).toEqual([
      'IDENTITY_DOCUMENT',
      'BIRTH_CERTIFICATE',
      'MEDICAL_CERTIFICATE',
      'PASSPORT_SIZE_PHOTOGRAPHS',
    ]);
    // Stage names come from the API (never hard-coded in the frontend).
    expect(light.body.stageRequirements).toContainEqual(
      expect.objectContaining({
        stageType: 'THEORY_TRAINING',
        label: 'Written test training',
        kind: 'SCHOOL_ACTIVITY',
        applicability: 'OPTIONAL',
      }),
    );
    expect(light.body.stageRequirements).toContainEqual(
      expect.objectContaining({
        stageType: 'PRACTICAL_TEST',
        label: 'Practical test',
        kind: 'OFFICIAL',
        scope: 'VEHICLE_CLASS',
      }),
    );
    // Platform-internal notes never reach schools.
    expect(light.body).not.toHaveProperty('verificationNotes');
    expect(light.body).not.toHaveProperty('changeSummary');
    expect(light.body.eligibilityRules[0]).not.toHaveProperty(
      'verificationNote',
    );

    // A Grade C branch does not offer heavy classes.
    const heavy = await options(
      s.owner,
      s.mainBranchId,
      await applicationTypeId(prisma, 'FIRST_HEAVY_LICENCE'),
    ).expect(200);
    expect(heavy.body.collectsExistingLicence).toBe(true);
    expect(
      (
        heavy.body.vehicleClasses as {
          available: boolean;
          unavailableReason: string;
        }[]
      ).every(
        (c) =>
          !c.available && c.unavailableReason === 'VEHICLE_CLASS_NOT_OFFERED',
      ),
    ).toBe(true);
  });

  it('hides future and withdrawn versions, and checks the working branch', async () => {
    const s = await onboard('DS905');
    const typeId = await applicationTypeId(prisma, 'FIRST_LIGHT_LICENCE');
    const draft = (
      await prisma.licenceApplicationTypeVersion.findFirstOrThrow({
        where: { applicationTypeId: typeId },
      })
    ).id;
    const publish = (effectiveFrom?: string) =>
      http()
        .post(`/platform/regulatory/versions/${draft}/publish`)
        .set(bearer(adminToken))
        .send({
          changeSummary: 'Initial',
          acknowledgeVerificationNotes: true,
          ...(effectiveFrom ? { effectiveFrom } : {}),
        });

    // Scheduled for tomorrow: not offered yet.
    await publish(new Date(Date.now() + 86_400_000).toISOString()).expect(200);
    expect(
      (
        await http()
          .get('/tenant/licence-application-types')
          .set(bearer(s.owner))
          .expect(200)
      ).body.items,
    ).toEqual([]);
    await options(s.owner, s.mainBranchId, typeId).expect(404);

    // Cancel it, publish a version in force now, then withdraw that one.
    await http()
      .post(`/platform/regulatory/versions/${draft}/retire`)
      .set(bearer(adminToken))
      .expect(200);
    const v2 = (
      await http()
        .post(`/platform/regulatory/application-types/${typeId}/versions`)
        .set(bearer(adminToken))
        .send({ cloneFromVersionId: draft })
        .expect(201)
    ).body.id as string;
    await http()
      .post(`/platform/regulatory/versions/${v2}/publish`)
      .set(bearer(adminToken))
      .send({ changeSummary: 'Now', acknowledgeVerificationNotes: true })
      .expect(200);
    await options(s.owner, s.mainBranchId, typeId)
      .expect(200)
      .expect(({ body }) => expect(body.id).toBe(v2));

    // A branch the user can't work in is refused.
    const other = await onboard('DS906');
    await options(s.owner, other.mainBranchId, typeId).expect(403);

    await http()
      .post(`/platform/regulatory/versions/${v2}/retire`)
      .set(bearer(adminToken))
      .expect(200);
    expect(
      (
        await http()
          .get('/tenant/licence-application-types')
          .set(bearer(s.owner))
          .expect(200)
      ).body.items,
    ).toEqual([]);
    await options(s.owner, s.mainBranchId, typeId).expect(404);
  });

  it('marks every class unavailable in a branch without a licence', async () => {
    const s = await onboard('DS903');
    await publishSeededVersions(prisma, ['FIRST_LIGHT_LICENCE']);
    const kandy = (
      await http()
        .post('/tenant/branches')
        .set(bearer(s.owner))
        .send({
          name: 'Kandy',
          address: '5 Peradeniya Road',
          district: 'KANDY',
          phone: '0812223333',
        })
        .expect(201)
    ).body.id as string;
    const res = await options(
      s.owner,
      kandy,
      await applicationTypeId(prisma, 'FIRST_LIGHT_LICENCE'),
    ).expect(200);
    expect(
      (res.body.vehicleClasses as { unavailableReason: string }[]).map(
        (c) => c.unavailableReason,
      ),
    ).toEqual(Array(4).fill('BRANCH_PROFILE_INCOMPLETE'));
  });

  it('hides deactivated types and lets only application staff open the form', async () => {
    const s = await onboard('DS904');
    await publishSeededVersions(prisma);
    const instructor = await staff('DS904', s, 'INSTRUCTOR');
    const frontDesk = await staff('DS904', s, 'FRONT_DESK');
    const typeId = await applicationTypeId(prisma, 'FIRST_LIGHT_LICENCE');

    await http()
      .get('/tenant/licence-application-types')
      .set(bearer(instructor))
      .expect(200);
    await options(instructor, s.mainBranchId, typeId).expect(403);
    await options(frontDesk, s.mainBranchId, typeId).expect(200);
    await http()
      .get('/tenant/licence-applications/options')
      .set(bearer(frontDesk))
      .query({ applicationTypeId: typeId })
      .expect(400);

    await http()
      .post(`/platform/regulatory/application-types/${typeId}/deactivate`)
      .set(bearer(adminToken))
      .expect(200);
    const list = await http()
      .get('/tenant/licence-application-types')
      .set(bearer(frontDesk))
      .expect(200);
    expect(
      (list.body.items as { code: string }[]).map((t) => t.code),
    ).not.toContain('FIRST_LIGHT_LICENCE');
    await options(frontDesk, s.mainBranchId, typeId).expect(404);

    // Schools have no way to change the global configuration.
    await http()
      .post('/tenant/licence-application-types')
      .set(bearer(s.owner))
      .send({ code: 'MINE', name: 'Mine' })
      .expect(404);
    await http()
      .get('/platform/regulatory/application-types')
      .set(bearer(s.owner))
      .expect(401);
  });
});
