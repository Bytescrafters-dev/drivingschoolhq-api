import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../../src/app.module.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import {
  PlanLimitCode,
  PlatformRole,
} from '../../src/generated/prisma/enums.js';
import { OBJECT_STORAGE } from '../../src/storage/interfaces/object-storage.js';
import { createTestPrisma, resetDatabase } from '../support/database.js';
import { InMemoryObjectStorage } from '../support/storage-fakes.js';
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

describe('Student Training ID (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let adminToken: string;
  let planPriceId: string;
  let versions: Record<string, string>;
  const objects = new InMemoryObjectStorage();
  const http = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  beforeAll(async () => {
    prisma = createTestPrisma();
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(OBJECT_STORAGE)
      .useValue(objects)
      .compile();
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

  async function branch(s: School, name: string): Promise<string> {
    const id = (
      await http()
        .post('/tenant/branches')
        .set(bearer(s.owner))
        .send({
          name,
          address: '5 Peradeniya Road',
          district: 'KANDY',
          phone: '0812223333',
        })
        .expect(201)
    ).body.id as string;
    await http()
      .post(`/tenant/branches/${id}/licence`)
      .set(bearer(s.owner))
      .send({ ...GRADE_C_LICENCE, licenceNumber: `DS/CP/${name}` })
      .expect(201);
    return id;
  }

  const base = (id: string) => `/tenant/licence-applications/${id}`;

  async function open(
    s: School,
    customerId: string,
    options: { branchId?: string; free?: boolean } = {},
  ) {
    const type = 'FIRST_LIGHT_LICENCE';
    const body = {
      requestId: crypto.randomUUID(),
      customerId,
      applicationTypeId: await applicationTypeId(prisma, type),
      expectedVersionId: versions[type],
      vehicleClassCodes: ['B'],
      packagePrice: options.free
        ? { amount: '0', notes: 'Scholarship' }
        : { amount: '25000' },
    };
    return (
      await http()
        .post('/tenant/licence-applications')
        .set(bearer(s.owner))
        .set('X-Branch-Id', options.branchId ?? s.mainBranchId)
        .send(body)
        .expect(201)
    ).body.application as {
      id: string;
      applicationNumber: string;
      scanIdentifier: string;
    };
  }

  /** Gives the customer a profile photo and refreshes the draft's snapshot. */
  async function addPhoto(s: School, customerId: string, id: string) {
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
      .post(`${base(id)}/refresh-applicant-snapshot`)
      .set(bearer(s.owner))
      .expect(200);
  }

  const print = (token: string, id: string) =>
    http()
      .get(`${base(id)}/student-id`)
      .set(bearer(token));

  const scan = (token: string, branchId: string, body: object) =>
    http()
      .post('/tenant/licence-applications/scan')
      .set(bearer(token))
      .set('X-Branch-Id', branchId)
      .send(body);

  it('prints the card in any status from the snapshot, with a stable QR', async () => {
    const s = await onboard('DS501');
    const desk = await staff('DS501', s, 'FRONT_DESK');
    const instructor = await staff('DS501', s, 'INSTRUCTOR');
    const accountant = await staff('DS501', s, 'ACCOUNTANT');
    const customerId = await customer(s, '199112345801');
    const app = await open(s, customerId);

    // A draft prints too (no photo yet).
    const draft = (await print(desk, app.id).expect(200)).body;
    expect(draft).toEqual({
      title: 'Student Training ID',
      disclaimer:
        'For driving-school use only. Not a DMT driving licence or learner permit.',
      school: { displayName: 'School DS501', dsCode: 'DS501' },
      issuingBranch: { name: expect.any(String) },
      applicant: {
        nameWithInitials: 'N. K. P801',
        lastName: 'P801',
        otherNames: 'Nimal Kumara',
      },
      photo: null,
      applicationNumber: app.applicationNumber,
      applicationType: {
        code: 'FIRST_LIGHT_LICENCE',
        name: expect.any(String),
      },
      vehicleClasses: [{ code: 'B', name: expect.any(String) }],
      registeredAt: expect.any(String),
      activatedAt: null,
      qr: { payload: `DSHQ1:${app.scanIdentifier}` },
    });
    const text = JSON.stringify(draft);
    for (const secret of [
      '199112345801',
      '1991-08-21',
      '0771234567',
      'Temple',
    ]) {
      expect(text).not.toContain(secret);
    }
    await print(instructor, app.id).expect(403);
    await print(accountant, app.id).expect(403);

    // With a photo: a short-lived inline link.
    await addPhoto(s, customerId, app.id);
    const withPhoto = (await print(desk, app.id).expect(200)).body;
    expect(withPhoto.photo).toEqual({
      url: expect.any(String),
      expiresAt: expect.any(String),
    });

    // Live customer changes don't reach the card (snapshot only).
    await prisma.customer.update({
      where: { id: customerId },
      data: { lastName: 'Changed', nameWithInitials: 'N. K. Changed' },
    });
    expect((await print(desk, app.id).expect(200)).body.applicant).toEqual(
      draft.applicant,
    );

    // A class amendment updates the classes on a reprint, never the QR.
    const { financialSequence } = (
      await http()
        .get(`${base(app.id)}/financial-summary`)
        .set(bearer(s.owner))
        .expect(200)
    ).body;
    await http()
      .post(`${base(app.id)}/class-amendments`)
      .set(bearer(s.owner))
      .send({
        expectedFinancialSequence: financialSequence,
        add: ['A'],
        reason: 'Customer request',
        price: { unchanged: true },
      })
      .expect(201);
    const reprint = (await print(desk, app.id).expect(200)).body;
    expect(
      reprint.vehicleClasses.map((c: { code: string }) => c.code).sort(),
    ).toEqual(['A', 'B']);
    expect(reprint.qr).toEqual(draft.qr);

    // Every print is audited, ids only.
    const audits = await prisma.tenantAuditLog.findMany({
      where: {
        targetId: app.id,
        action: 'LICENCE_APPLICATION_STUDENT_ID_PRINTED',
      },
    });
    expect(audits).toHaveLength(4);
    expect(JSON.stringify(audits)).not.toContain(app.scanIdentifier);
  });

  it('identifies an application by QR or number in the working branch, without changing it', async () => {
    const s = await onboard('DS502');
    const instructor = await staff('DS502', s, 'INSTRUCTOR');
    const accountant = await staff('DS502', s, 'ACCOUNTANT');
    const customerId = await customer(s, '199112345811');
    const app = await open(s, customerId, { free: true });
    const detail = async () =>
      (await http().get(base(app.id)).set(bearer(s.owner)).expect(200)).body
        .application;
    const before = await detail();

    const byCode = (
      await scan(instructor, s.mainBranchId, {
        code: `DSHQ1:${app.scanIdentifier}`,
      }).expect(200)
    ).body;
    expect(byCode).toEqual({
      application: {
        id: app.id,
        applicationNumber: app.applicationNumber,
        status: 'DRAFT',
        applicationType: {
          code: 'FIRST_LIGHT_LICENCE',
          name: expect.any(String),
        },
      },
      applicant: { nameWithInitials: 'N. K. P811' },
      photo: null,
      vehicleClasses: [{ code: 'B', name: expect.any(String) }],
      branch: { name: expect.any(String) },
    });
    // Manual fallbacks find the same application.
    for (const body of [
      { applicationNumber: app.applicationNumber.toLowerCase() },
      { applicationNumber: app.applicationNumber.replace('-', '') },
      { code: app.scanIdentifier },
    ]) {
      expect(
        (await scan(instructor, s.mainBranchId, body).expect(200)).body,
      ).toEqual(byCode);
    }
    // Identification only: nothing changed.
    const after = await detail();
    expect(after.revision).toBe(before.revision);
    expect(after.updatedAt).toBe(before.updatedAt);

    // Any status is identified, with its status; a new application gets a
    // different identifier and the old card still finds the old case.
    await http()
      .post(`${base(app.id)}/cancel`)
      .set(bearer(s.owner))
      .send({ reason: 'Moved abroad' })
      .expect(200);
    const next = await open(s, customerId, { free: true });
    expect(next.scanIdentifier).not.toBe(app.scanIdentifier);
    const old = (
      await scan(instructor, s.mainBranchId, {
        code: `DSHQ1:${app.scanIdentifier}`,
      }).expect(200)
    ).body;
    expect(old.application).toMatchObject({ id: app.id, status: 'CANCELLED' });

    // Permissions and input.
    await scan(accountant, s.mainBranchId, { code: app.scanIdentifier }).expect(
      403,
    );
    const bad: [object, string][] = [
      [{ code: 'https://example.com/x' }, 'SCAN_CODE_INVALID'],
      [{ code: `DSHQ2:${app.scanIdentifier}` }, 'SCAN_CODE_INVALID'],
      [{}, 'VALIDATION_FAILED'],
      [
        { code: app.scanIdentifier, applicationNumber: app.applicationNumber },
        'VALIDATION_FAILED',
      ],
      [{ applicationNumber: 'X-1' }, 'VALIDATION_FAILED'],
      [{ code: 'x'.repeat(101) }, 'VALIDATION_FAILED'],
    ];
    for (const [body, code] of bad) {
      await scan(instructor, s.mainBranchId, body)
        .expect(400)
        .expect(({ body: error }) => expect(error.code).toBe(code));
    }
    await scan(instructor, s.mainBranchId, { code: crypto.randomUUID() })
      .expect(404)
      .expect(({ body }) => expect(body.code).toBe('APPLICATION_NOT_FOUND'));
    await http()
      .post('/tenant/licence-applications/scan')
      .set(bearer(instructor))
      .send({ code: app.scanIdentifier })
      .expect(400)
      .expect(({ body }) => expect(body.code).toBe('BRANCH_REQUIRED'));
  });

  it('keeps cards inside their school and branch', async () => {
    const s = await onboard('DS503');
    const other = await onboard('DS504');
    const kandy = await branch(s, 'Kandy');
    const main = await open(s, await customer(s, '199112345821'));
    const kandyApp = await open(s, await customer(s, '199112345822'), {
      branchId: kandy,
    });
    await http()
      .post('/tenant/staff')
      .set(bearer(s.owner))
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
    const kandyDesk = await firstLogin('DS503', 'kandy.desk@school.lk');

    // Only the working branch: the owner reaches Kandy's case from Kandy.
    for (const body of [
      { code: kandyApp.scanIdentifier },
      { applicationNumber: kandyApp.applicationNumber },
    ]) {
      await scan(s.owner, s.mainBranchId, body)
        .expect(404)
        .expect(({ body: e }) => expect(e.code).toBe('APPLICATION_NOT_FOUND'));
      await scan(s.owner, kandy, body).expect(200);
    }
    // The card shows the branch that issued it.
    const kandyName = (await print(s.owner, kandyApp.id).expect(200)).body
      .issuingBranch.name;
    expect(kandyName).toBe('Kandy');

    // Another branch's staff can't print or use that branch's context.
    await print(kandyDesk, main.id)
      .expect(404)
      .expect(({ body }) => expect(body.code).toBe('APPLICATION_NOT_FOUND'));
    await scan(kandyDesk, s.mainBranchId, { code: main.scanIdentifier })
      .expect(403)
      .expect(({ body }) => expect(body.code).toBe('BRANCH_ACCESS_DENIED'));
    await scan(kandyDesk, kandy, { code: main.scanIdentifier }).expect(404);

    // Another school: a valid card from elsewhere is simply not found.
    await scan(other.owner, other.mainBranchId, {
      code: `DSHQ1:${main.scanIdentifier}`,
    }).expect(404);
    await scan(other.owner, other.mainBranchId, {
      applicationNumber: main.applicationNumber,
    }).expect(404);
    await print(other.owner, main.id).expect(404);

    // A suspended school can't scan.
    await http()
      .post(`/platform/tenants/${s.tenantId}/suspend`)
      .set(bearer(adminToken))
      .send({ reason: 'COMPLIANCE' })
      .expect(200);
    await scan(s.owner, s.mainBranchId, { code: main.scanIdentifier })
      .expect(403)
      .expect(({ body }) => expect(body.code).toBe('TENANT_SUSPENDED'));
  });

  it('limits scans per signed-in user', async () => {
    const s = await onboard('DS505');
    const instructor = await staff('DS505', s, 'INSTRUCTOR');
    const app = await open(s, await customer(s, '199112345831'));
    const body = { code: app.scanIdentifier };
    for (let i = 0; i < 60; i++) {
      await scan(instructor, s.mainBranchId, body).expect(200);
    }
    await scan(instructor, s.mainBranchId, body).expect(429);
    // Another user from the same address keeps scanning.
    await scan(s.owner, s.mainBranchId, body).expect(200);
  });
});
