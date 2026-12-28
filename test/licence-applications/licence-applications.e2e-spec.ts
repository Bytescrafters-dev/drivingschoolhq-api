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

const NIMAL = {
  lastName: 'Perera',
  otherNames: 'Nimal Kumara',
  nameWithInitials: 'N. K. Perera',
  nicNumber: '912345678V',
  dateOfBirth: '1991-08-21',
  gender: 'MALE',
  phone: '0771234567',
  addressLine1: '12 Temple Road',
  city: 'Kandy',
  district: 'KANDY',
  heightCm: 172,
  bloodGroup: 'O_POS',
  drivingConditions: [{ type: 'MONOCULAR_VISION', note: 'Left eye' }],
};

interface School {
  tenantId: string;
  owner: string;
  mainBranchId: string;
}

describe('Licence applications (e2e)', () => {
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
    await licence(owner, mainBranchId);
    return { tenantId: created.body.id as string, owner, mainBranchId };
  }

  const licence = (token: string, branchId: string) =>
    http()
      .post(`/tenant/branches/${branchId}/licence`)
      .set(bearer(token))
      .send(GRADE_C_LICENCE)
      .expect(201);

  async function addBranch(token: string, name: string): Promise<string> {
    const id = (
      await http()
        .post('/tenant/branches')
        .set(bearer(token))
        .send({
          name,
          address: '5 Peradeniya Road',
          district: 'KANDY',
          phone: '0812223333',
        })
        .expect(201)
    ).body.id as string;
    await licence(token, id);
    return id;
  }

  async function staff(
    dsCode: string,
    school: School,
    role: string,
    branchId = school.mainBranchId,
  ): Promise<string> {
    const email = `${role.toLowerCase()}.${branchId.slice(0, 6)}@school.lk`;
    await http()
      .post('/tenant/staff')
      .set(bearer(school.owner))
      .send({
        fullName: role,
        temporaryPassword: TEMP,
        email,
        role,
        branchAccess: 'SELECTED',
        branchIds: [branchId],
        defaultBranchId: branchId,
      })
      .expect(201);
    return firstLogin(dsCode, email);
  }

  async function customer(
    token: string,
    branchId: string,
    body: object = NIMAL,
  ): Promise<string> {
    return (
      await http()
        .post('/tenant/customers')
        .set(bearer(token))
        .set('X-Branch-Id', branchId)
        .send(body)
        .expect(201)
    ).body.customer.id as string;
  }

  /**
   * A fresh submission (new request id). Core tests use a free package so
   * closing needs no financial disposition; finance tests set real prices.
   */
  const create = (token: string, branchId: string, body: object) =>
    http()
      .post('/tenant/licence-applications')
      .set(bearer(token))
      .set('X-Branch-Id', branchId)
      .send({
        requestId: crypto.randomUUID(),
        packagePrice: { amount: '0', notes: 'Test package' },
        ...body,
      });

  /** Adds/withdraws classes keeping the price (sequence from the summary). */
  async function amendClasses(
    token: string,
    id: string,
    change: { add?: string[]; withdraw?: string[] },
  ) {
    const { financialSequence } = (
      await http()
        .get(`/tenant/licence-applications/${id}/financial-summary`)
        .set(bearer(token))
        .expect(200)
    ).body;
    return (
      await http()
        .post(`/tenant/licence-applications/${id}/class-amendments`)
        .set(bearer(token))
        .send({
          expectedFinancialSequence: financialSequence,
          ...change,
          reason: 'Customer request',
          price: { unchanged: true },
        })
        .expect(201)
    ).body;
  }

  async function firstLight(customerId: string, classes = ['A', 'B']) {
    return {
      customerId,
      applicationTypeId: await applicationTypeId(prisma, 'FIRST_LIGHT_LICENCE'),
      expectedVersionId: versions.FIRST_LIGHT_LICENCE,
      vehicleClassCodes: classes,
    };
  }

  const detail = (token: string, id: string, branchId?: string) => {
    const req = http()
      .get(`/tenant/licence-applications/${id}`)
      .set(bearer(token));
    return branchId ? req.set('X-Branch-Id', branchId) : req;
  };

  it('front desk opens a draft for an existing customer, pinned to the published configuration', async () => {
    const s = await onboard('DS101');
    const desk = await staff('DS101', s, 'FRONT_DESK');
    const customerId = await customer(desk, s.mainBranchId);

    const created = await create(
      desk,
      s.mainBranchId,
      await firstLight(customerId, ['b', 'A']),
    ).expect(201);
    const application = created.body.application;
    expect(created.body.warnings).toEqual([]);
    expect(application).toMatchObject({
      applicationNumber: 'LA-000001',
      status: 'DRAFT',
      revision: 1,
      dmtApplicationDate: null,
      activatedAt: null,
      branch: { id: s.mainBranchId },
      customer: { id: customerId, customerNumber: 'CUS-000001' },
      version: {
        id: versions.FIRST_LIGHT_LICENCE,
        versionNumber: 1,
        applicationType: { code: 'FIRST_LIGHT_LICENCE' },
      },
      vehicleClasses: [
        { vehicleClass: { code: 'A' }, status: 'ACTIVE' },
        { vehicleClass: { code: 'B' }, status: 'ACTIVE' },
      ],
      applicantSnapshot: {
        lastName: 'Perera',
        nicNumber: '912345678V',
        dateOfBirth: '1991-08-21',
        heightCm: 172,
        phone: '+94771234567',
        photo: null,
        drivingConditionTypes: ['MONOCULAR_VISION'],
        requiresSpecialAssessment: true,
        customerChangedSince: false,
      },
      existingLicence: null,
    });
    expect(application.scanIdentifier).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    // Only what the application needs is copied.
    expect(application.applicantSnapshot).not.toHaveProperty('bloodGroup');
    expect(application.applicantSnapshot).not.toHaveProperty('nicKey');
    expect(JSON.stringify(application)).not.toContain('Left eye');
    expect(application).not.toHaveProperty('tenantId');

    // Detail, pinned configuration, list and search.
    await detail(desk, application.id).expect(200);
    const config = await http()
      .get(`/tenant/licence-applications/${application.id}/configuration`)
      .set(bearer(desk))
      .expect(200);
    expect(config.body).toMatchObject({
      id: versions.FIRST_LIGHT_LICENCE,
      applicationType: { code: 'FIRST_LIGHT_LICENCE' },
    });
    expect(config.body).not.toHaveProperty('verificationNotes');
    for (const search of ['LA-000001', 'perera', '91234', 'CUS-000001']) {
      const found = await http()
        .get('/tenant/licence-applications')
        .set(bearer(desk))
        .set('X-Branch-Id', s.mainBranchId)
        .query({ search })
        .expect(200);
      expect(found.body).toMatchObject({
        total: 1,
        items: [
          {
            applicationNumber: 'LA-000001',
            vehicleClassCodes: ['A', 'B'],
            applicant: { lastName: 'Perera' },
            applicationType: { code: 'FIRST_LIGHT_LICENCE' },
          },
        ],
      });
    }
    const byClass = await http()
      .get('/tenant/licence-applications')
      .set(bearer(desk))
      .set('X-Branch-Id', s.mainBranchId)
      .query({ vehicleClassCode: 'B1' })
      .expect(200);
    expect(byClass.body.total).toBe(0);

    const audit = await prisma.tenantAuditLog.findFirstOrThrow({
      where: { action: 'LICENCE_APPLICATION_CREATED' },
    });
    expect(audit).toMatchObject({
      targetType: 'LICENCE_APPLICATION',
      targetId: application.id,
      branchId: s.mainBranchId,
    });
    expect(JSON.stringify(audit.metadata)).not.toContain('912345678');
  });

  it('enforces one open application per customer and validates the request', async () => {
    const s = await onboard('DS102');
    const customerId = await customer(s.owner, s.mainBranchId);
    const body = await firstLight(customerId);

    await create(s.owner, s.mainBranchId, { ...body, vehicleClassCodes: ['C'] })
      .expect(400)
      .expect(({ body: b }) =>
        expect(b.code).toBe('VEHICLE_CLASS_NOT_ALLOWED_FOR_APPLICATION_TYPE'),
      );
    await create(s.owner, s.mainBranchId, {
      ...body,
      expectedVersionId: versions.FIRST_HEAVY_LICENCE,
    })
      .expect(409)
      .expect(({ body: b }) =>
        expect(b).toMatchObject({
          code: 'APPLICATION_TYPE_VERSION_STALE',
          details: { currentVersionId: versions.FIRST_LIGHT_LICENCE },
        }),
      );
    await create(s.owner, s.mainBranchId, {
      ...body,
      existingLicence: { licenceNumber: 'B123' },
    })
      .expect(400)
      .expect(({ body: b }) =>
        expect(b.code).toBe('EXISTING_LICENCE_NOT_APPLICABLE'),
      );
    // A Grade C branch doesn't offer heavy classes.
    await create(s.owner, s.mainBranchId, {
      customerId,
      applicationTypeId: await applicationTypeId(prisma, 'FIRST_HEAVY_LICENCE'),
      expectedVersionId: versions.FIRST_HEAVY_LICENCE,
      vehicleClassCodes: ['C1'],
    })
      .expect(409)
      .expect(({ body: b }) =>
        expect(b).toMatchObject({
          code: 'VEHICLE_CLASS_NOT_OFFERED_BY_BRANCH',
          details: { vehicleClassCodes: ['C1'] },
        }),
      );
    await create(s.owner, s.mainBranchId, {
      ...body,
      customerId: crypto.randomUUID(),
    })
      .expect(404)
      .expect(({ body: b }) => expect(b.code).toBe('CUSTOMER_NOT_FOUND'));

    const first = (await create(s.owner, s.mainBranchId, body).expect(201)).body
      .application;
    const conflict = await create(s.owner, s.mainBranchId, body).expect(409);
    expect(conflict.body).toMatchObject({
      code: 'CUSTOMER_HAS_OPEN_APPLICATION',
      details: {
        applicationId: first.id,
        applicationNumber: 'LA-000001',
        status: 'DRAFT',
      },
    });
    // Any type counts: one open case per person.
    await create(s.owner, s.mainBranchId, {
      customerId,
      applicationTypeId: await applicationTypeId(prisma, 'EXTEND_LIGHT_CLASS'),
      expectedVersionId: versions.EXTEND_LIGHT_CLASS,
      vehicleClassCodes: ['A'],
    }).expect(409);

    // Customers with an open application can't be deactivated.
    await http()
      .post(`/tenant/customers/${customerId}/deactivate`)
      .set(bearer(s.owner))
      .send({ reason: 'Left' })
      .expect(409)
      .expect(({ body: b }) =>
        expect(b.code).toBe('CUSTOMER_HAS_OPEN_APPLICATION'),
      );

    // A closed application frees the slot; numbers keep counting.
    await http()
      .post(`/tenant/licence-applications/${first.id}/cancel`)
      .set(bearer(s.owner))
      .send({ reason: 'Wrong type' })
      .expect(200)
      .expect(({ body: b }) =>
        expect(b.application).toMatchObject({
          status: 'CANCELLED',
          finalizationReason: 'Wrong type',
          finalizedBy: { fullName: 'Owner' },
        }),
      );
    const second = await create(s.owner, s.mainBranchId, body).expect(201);
    expect(second.body.application.applicationNumber).toBe('LA-000002');

    // Status groups for the list tabs.
    const listed = async (status: string) =>
      (
        await http()
          .get('/tenant/licence-applications')
          .set(bearer(s.owner))
          .set('X-Branch-Id', s.mainBranchId)
          .query({ status, sort: 'applicationNumber' })
          .expect(200)
      ).body.items.map(
        (i: { applicationNumber: string }) => i.applicationNumber,
      );
    expect(await listed('OPEN')).toEqual(['LA-000002']);
    expect(await listed('CLOSED')).toEqual(['LA-000001']);
    expect(await listed('CANCELLED')).toEqual(['LA-000001']);
    expect(await listed('ALL')).toEqual(['LA-000001', 'LA-000002']);
    await http()
      .get('/tenant/licence-applications')
      .set(bearer(s.owner))
      .set('X-Branch-Id', s.mainBranchId)
      .query({ status: 'FOO' })
      .expect(400);

    // Closed applications are read-only.
    await http()
      .patch(`/tenant/licence-applications/${first.id}`)
      .set(bearer(s.owner))
      .send({ existingLicence: null })
      .expect(409)
      .expect(({ body: b }) =>
        expect(b.code).toBe('INVALID_APPLICATION_TRANSITION'),
      );
  });

  it('edits drafts, refreshes the snapshot explicitly and records the DMT date', async () => {
    const s = await onboard('DS103');
    const customerId = await customer(s.owner, s.mainBranchId);
    const id = (
      await create(
        s.owner,
        s.mainBranchId,
        await firstLight(customerId),
      ).expect(201)
    ).body.application.id as string;

    // Classes change through amendments only.
    await http()
      .patch(`/tenant/licence-applications/${id}`)
      .set(bearer(s.owner))
      .send({ vehicleClassCodes: ['B1', 'B'] })
      .expect(400);
    const edited = await amendClasses(s.owner, id, {
      add: ['B1'],
      withdraw: ['A'],
    });
    expect(edited.application).toMatchObject({
      revision: 2,
      vehicleClasses: [
        { vehicleClass: { code: 'A' }, status: 'WITHDRAWN' },
        { vehicleClass: { code: 'B1' }, status: 'ACTIVE' },
        { vehicleClass: { code: 'B' }, status: 'ACTIVE' },
      ],
    });

    // The customer changes: the snapshot does not, until refreshed.
    await http()
      .patch(`/tenant/customers/${customerId}`)
      .set(bearer(s.owner))
      .send({ phone: '0779999999', heightCm: 173 })
      .expect(200);
    const stale = await detail(s.owner, id).expect(200);
    expect(stale.body.application.applicantSnapshot).toMatchObject({
      phone: '+94771234567',
      heightCm: 172,
      customerChangedSince: true,
    });
    const refreshed = await http()
      .post(`/tenant/licence-applications/${id}/refresh-applicant-snapshot`)
      .set(bearer(s.owner))
      .expect(200);
    expect(refreshed.body.application).toMatchObject({
      revision: 3,
      applicantSnapshot: {
        phone: '+94779999999',
        heightCm: 173,
        customerChangedSince: false,
      },
    });
    const refreshAudit = await prisma.tenantAuditLog.findFirstOrThrow({
      where: { action: 'LICENCE_APPLICATION_SNAPSHOT_REFRESHED' },
    });
    expect(refreshAudit.metadata).toEqual({ fields: ['phone', 'heightCm'] });

    // DMT date: never in the future; may predate school registration.
    const tomorrow = new Date(Date.now() + 2 * 86_400_000)
      .toISOString()
      .slice(0, 10);
    await http()
      .put(`/tenant/licence-applications/${id}/dmt-application-date`)
      .set(bearer(s.owner))
      .send({ date: tomorrow })
      .expect(400)
      .expect(({ body }) =>
        expect(body.code).toBe('DMT_APPLICATION_DATE_IN_FUTURE'),
      );
    const dated = await http()
      .put(`/tenant/licence-applications/${id}/dmt-application-date`)
      .set(bearer(s.owner))
      .send({ date: '2026-01-05' })
      .expect(200);
    expect(dated.body.application).toMatchObject({
      dmtApplicationDate: '2026-01-05',
      revision: 4,
    });
    await http()
      .put(`/tenant/licence-applications/${id}/dmt-application-date`)
      .set(bearer(s.owner))
      .send({ date: null })
      .expect(200)
      .expect(({ body }) =>
        expect(body.application.dmtApplicationDate).toBeNull(),
      );

    await http()
      .get(`/tenant/licence-applications/${id}/applicant-photo`)
      .set(bearer(s.owner))
      .expect(404)
      .expect(({ body }) => expect(body.code).toBe('APPLICANT_PHOTO_NOT_SET'));
  });

  it('records an existing licence for extension types and warns about classes already held', async () => {
    const s = await onboard('DS104');
    const customerId = await customer(s.owner, s.mainBranchId);
    const body = {
      customerId,
      applicationTypeId: await applicationTypeId(prisma, 'EXTEND_LIGHT_CLASS'),
      expectedVersionId: versions.EXTEND_LIGHT_CLASS,
      vehicleClassCodes: ['A', 'B'],
      existingLicence: {
        licenceNumber: 'B7654321',
        currentCardIssuedAt: '2024-02-01',
        expiresAt: '2032-01-31',
        classes: [{ vehicleClassCode: 'b', firstObtainedAt: '2014-05-10' }],
      },
    };
    await create(s.owner, s.mainBranchId, {
      ...body,
      existingLicence: {
        classes: [{ vehicleClassCode: 'B', firstObtainedAt: '1980-01-01' }],
      },
    })
      .expect(400)
      .expect(({ body: b }) => expect(b.code).toBe('INVALID_EXISTING_LICENCE'));

    const created = await create(s.owner, s.mainBranchId, body).expect(201);
    expect(created.body.application.existingLicence).toEqual({
      licenceNumber: 'B7654321',
      currentCardIssuedAt: '2024-02-01',
      expiresAt: '2032-01-31',
      classes: [
        {
          vehicleClass: expect.objectContaining({ code: 'B' }),
          firstObtainedAt: '2014-05-10',
        },
      ],
    });
    expect(created.body.warnings).toEqual([
      expect.objectContaining({
        code: 'REQUESTED_CLASS_ALREADY_HELD',
        vehicleClassCodes: ['B'],
      }),
    ]);

    // Editing or removing the recorded licence (draft only).
    const id = created.body.application.id as string;
    const cleared = await http()
      .patch(`/tenant/licence-applications/${id}`)
      .set(bearer(s.owner))
      .send({ existingLicence: null })
      .expect(200);
    expect(cleared.body).toMatchObject({
      application: { existingLicence: null, revision: 2 },
      warnings: [],
    });
  });

  it('scopes reads and actions to branches the user can access, ignoring X-Branch-Id on routes by id', async () => {
    const s = await onboard('DS105');
    const kandy = await addBranch(s.owner, 'Kandy');
    const kandyDesk = await staff('DS105', s, 'FRONT_DESK', kandy);
    const customerId = await customer(s.owner, s.mainBranchId);
    const mainApp = (
      await create(
        s.owner,
        s.mainBranchId,
        await firstLight(customerId),
      ).expect(201)
    ).body.application.id as string;

    // The owner (ALL access) opens it while working in Kandy: header ignored.
    await detail(s.owner, mainApp, kandy).expect(200);
    await http()
      .put(`/tenant/licence-applications/${mainApp}/dmt-application-date`)
      .set(bearer(s.owner))
      .set('X-Branch-Id', kandy)
      .send({ date: '2026-03-01' })
      .expect(200);
    const dmtAudit = await prisma.tenantAuditLog.findFirstOrThrow({
      where: { action: 'LICENCE_APPLICATION_DMT_DATE_SET' },
    });
    expect(dmtAudit.branchId).toBe(s.mainBranchId);

    // Kandy staff can't see or touch a Main Branch application.
    await detail(kandyDesk, mainApp).expect(404);
    await http()
      .post(`/tenant/licence-applications/${mainApp}/cancel`)
      .set(bearer(kandyDesk))
      .send({ reason: 'x' })
      .expect(404);
    const kandyList = await http()
      .get('/tenant/licence-applications')
      .set(bearer(kandyDesk))
      .set('X-Branch-Id', kandy)
      .expect(200);
    expect(kandyList.body.total).toBe(0);

    // ...nor learn about it from a conflict or the customer's history.
    const conflict = await create(
      kandyDesk,
      kandy,
      await firstLight(customerId),
    ).expect(409);
    expect(conflict.body.code).toBe('CUSTOMER_HAS_OPEN_APPLICATION');
    expect(conflict.body).not.toHaveProperty('details');
    const history = await http()
      .get(`/tenant/customers/${customerId}/licence-applications`)
      .set(bearer(kandyDesk))
      .expect(200);
    expect(history.body.items).toEqual([]);
    const ownerHistory = await http()
      .get(`/tenant/customers/${customerId}/licence-applications`)
      .set(bearer(s.owner))
      .expect(200);
    expect(ownerHistory.body.items).toEqual([
      expect.objectContaining({
        id: mainApp,
        branch: { id: s.mainBranchId, name: expect.any(String) },
      }),
    ]);

    // A customer registered in Main can apply in Kandy once the slot is free.
    await http()
      .post(`/tenant/licence-applications/${mainApp}/cancel`)
      .set(bearer(s.owner))
      .send({ reason: 'Moving to Kandy' })
      .expect(200);
    const kandyApp = await create(
      kandyDesk,
      kandy,
      await firstLight(customerId),
    ).expect(201);
    expect(kandyApp.body.application.branch.id).toBe(kandy);
    const customerAfter = await http()
      .get(`/tenant/customers/${customerId}`)
      .set(bearer(s.owner))
      .expect(200);
    expect(customerAfter.body.registeredBranch.id).toBe(s.mainBranchId);

    // Another school can't see either.
    const other = await onboard('DS106');
    await detail(other.owner, kandyApp.body.application.id).expect(404);
  });

  it('lets front desk discard drafts, but only managers close activated cases or abandon', async () => {
    const s = await onboard('DS107');
    const desk = await staff('DS107', s, 'FRONT_DESK');
    const manager = await staff('DS107', s, 'BRANCH_MANAGER');
    const instructor = await staff('DS107', s, 'INSTRUCTOR');
    const nimal = await customer(desk, s.mainBranchId);
    const id = (
      await create(desk, s.mainBranchId, await firstLight(nimal)).expect(201)
    ).body.application.id as string;

    // Instructors may look, not act.
    await detail(instructor, id).expect(200);
    await create(instructor, s.mainBranchId, await firstLight(nimal)).expect(
      403,
    );
    await http()
      .post(`/tenant/licence-applications/${id}/abandon`)
      .set(bearer(desk))
      .send({ reason: 'No show' })
      .expect(403);

    // Simulate activation (9C) to check the cancel rule.
    await prisma.licenceApplication.update({
      where: { id },
      data: { status: 'ACTIVE', activatedAt: new Date() },
    });
    await http()
      .post(`/tenant/licence-applications/${id}/cancel`)
      .set(bearer(desk))
      .send({ reason: 'Changed mind' })
      .expect(403)
      .expect(({ body }) => expect(body.code).toBe('TENANT_PERMISSION_DENIED'));
    await http()
      .post(`/tenant/licence-applications/${id}/abandon`)
      .set(bearer(manager))
      .send({ reason: '  ' })
      .expect(400);
    await http()
      .post(`/tenant/licence-applications/${id}/abandon`)
      .set(bearer(manager))
      .send({ reason: 'No contact for 6 months' })
      .expect(200)
      .expect(({ body }) =>
        expect(body.application).toMatchObject({
          status: 'ABANDONED',
          finalizationReason: 'No contact for 6 months',
        }),
      );

    // A front-desk mistake can be discarded at once.
    const draft = (
      await create(desk, s.mainBranchId, await firstLight(nimal)).expect(201)
    ).body.application.id as string;
    await http()
      .post(`/tenant/licence-applications/${draft}/cancel`)
      .set(bearer(desk))
      .send({ reason: 'Created by mistake' })
      .expect(200);
    expect(
      (
        await prisma.tenantAuditLog.findMany({
          where: {
            targetType: 'LICENCE_APPLICATION',
            action: { not: { contains: 'PRICE' } },
            NOT: { action: { contains: 'FINANCIAL' } },
          },
          orderBy: { createdAt: 'asc' },
        })
      ).map((a) => a.action),
    ).toEqual([
      'LICENCE_APPLICATION_CREATED',
      'LICENCE_APPLICATION_ABANDONED',
      'LICENCE_APPLICATION_CREATED',
      'LICENCE_APPLICATION_CANCELLED',
    ]);
  });

  it('keeps branches and applications consistent when a branch closes or stops offering a class', async () => {
    const s = await onboard('DS109');
    const kandy = await addBranch(s.owner, 'Kandy');
    const customerId = await customer(s.owner, s.mainBranchId);
    const id = (
      await create(s.owner, kandy, await firstLight(customerId)).expect(201)
    ).body.application.id as string;

    // Kandy stops offering B: the draft keeps B, new requests can't add it.
    await http()
      .put(`/tenant/branches/${kandy}/vehicle-classes`)
      .set(bearer(s.owner))
      .send({ codes: ['A1', 'A', 'B1', 'G'] })
      .expect(200);
    const narrowed = await amendClasses(s.owner, id, { withdraw: ['A'] });
    expect(
      narrowed.application.vehicleClasses
        .filter((c: { status: string }) => c.status === 'ACTIVE')
        .map((c: { vehicleClass: { code: string } }) => c.vehicleClass.code),
    ).toEqual(['B']);
    // A withdrawn class comes back on a draft (same row reactivated).
    await amendClasses(s.owner, id, { add: ['A'] });
    const other = await customer(s.owner, s.mainBranchId, {
      ...NIMAL,
      nicNumber: '199212345678',
    });
    await create(s.owner, kandy, await firstLight(other, ['B']))
      .expect(409)
      .expect(({ body }) =>
        expect(body.code).toBe('VEHICLE_CLASS_NOT_OFFERED_BY_BRANCH'),
      );

    // A branch with open applications can't close.
    await http()
      .post(`/tenant/branches/${kandy}/close`)
      .set(bearer(s.owner))
      .expect(409)
      .expect(({ body }) =>
        expect(body.code).toBe('BRANCH_HAS_OPEN_APPLICATIONS'),
      );
    await http()
      .post(`/tenant/licence-applications/${id}/cancel`)
      .set(bearer(s.owner))
      .send({ reason: 'Branch closing' })
      .expect(200);
    await http()
      .post(`/tenant/branches/${kandy}/close`)
      .set(bearer(s.owner))
      .expect(200);

    // Its closed applications stay readable, never changeable.
    await detail(s.owner, id).expect(200);
    await http()
      .put(`/tenant/licence-applications/${id}/dmt-application-date`)
      .set(bearer(s.owner))
      .send({ date: '2026-01-05' })
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe('BRANCH_CLOSED'));

    // A branch without a recorded licence can't take applications.
    const unlicensed = (
      await http()
        .post('/tenant/branches')
        .set(bearer(s.owner))
        .send({
          name: 'Galle',
          address: '1 Fort Road',
          district: 'GALLE',
          phone: '0912223333',
        })
        .expect(201)
    ).body.id as string;
    await create(s.owner, unlicensed, await firstLight(other, ['B']))
      .expect(409)
      .expect(({ body }) =>
        expect(body.code).toBe('BRANCH_PROFILE_INCOMPLETE'),
      );

    // A withdrawn type can't be used for new applications.
    await http()
      .post(
        `/platform/regulatory/application-types/${await applicationTypeId(prisma, 'FIRST_LIGHT_LICENCE')}/deactivate`,
      )
      .set(bearer(adminToken))
      .expect(200);
    await create(s.owner, s.mainBranchId, await firstLight(other, ['B']))
      .expect(404)
      .expect(({ body }) =>
        expect(body.code).toBe('APPLICATION_TYPE_NOT_AVAILABLE'),
      );
  });

  it('rejects bad input with 400s and skips no-op changes', async () => {
    const s = await onboard('DS110');
    const customerId = await customer(s.owner, s.mainBranchId);
    const created = await create(s.owner, s.mainBranchId, {
      customerId,
      applicationTypeId: await applicationTypeId(prisma, 'EXTEND_LIGHT_CLASS'),
      expectedVersionId: versions.EXTEND_LIGHT_CLASS,
      vehicleClassCodes: ['A'],
      existingLicence: {
        licenceNumber: 'B1',
        classes: [{ vehicleClassCode: 'B', firstObtainedAt: '2015-01-01' }],
      },
    }).expect(201);
    const id = created.body.application.id as string;
    const patch = (body: object) =>
      http()
        .patch(`/tenant/licence-applications/${id}`)
        .set(bearer(s.owner))
        .send(body);

    await http()
      .put(`/tenant/licence-applications/${id}/dmt-application-date`)
      .set(bearer(s.owner))
      .send({ date: '2026-02-30' })
      .expect(400)
      .expect(({ body }) => expect(body.code).toBe('INVALID_DATE'));
    await patch({ vehicleClassCodes: null }).expect(400);

    // Same licence again: nothing changes, nothing audited.
    await patch({
      existingLicence: {
        licenceNumber: 'B1',
        classes: [{ vehicleClassCode: 'b', firstObtainedAt: '2015-01-01' }],
      },
    })
      .expect(200)
      .expect(({ body }) => expect(body.application.revision).toBe(1));
    expect(
      await prisma.tenantAuditLog.count({
        where: { action: 'LICENCE_APPLICATION_UPDATED' },
      }),
    ).toBe(0);

    // An edit outside the snapshot (blood group) raises the hint; refreshing
    // answers it without bumping the revision.
    await http()
      .patch(`/tenant/customers/${customerId}`)
      .set(bearer(s.owner))
      .send({ bloodGroup: 'A_POS' })
      .expect(200);
    expect(
      (await detail(s.owner, id).expect(200)).body.application.applicantSnapshot
        .customerChangedSince,
    ).toBe(true);
    const refreshed = await http()
      .post(`/tenant/licence-applications/${id}/refresh-applicant-snapshot`)
      .set(bearer(s.owner))
      .expect(200);
    expect(refreshed.body.application).toMatchObject({
      revision: 1,
      applicantSnapshot: { customerChangedSince: false },
    });

    // The number is found with or without its hyphen.
    const found = await http()
      .get('/tenant/licence-applications')
      .set(bearer(s.owner))
      .set('X-Branch-Id', s.mainBranchId)
      .query({ search: 'la000001' })
      .expect(200);
    expect(found.body.total).toBe(1);
  });

  it('never lets another school or an unassigned branch reach an application by id', async () => {
    const s = await onboard('DS111');
    const kandy = await addBranch(s.owner, 'Kandy');
    const kandyDesk = await staff('DS111', s, 'FRONT_DESK', kandy);
    const customerId = await customer(s.owner, s.mainBranchId);
    const id = (
      await create(
        s.owner,
        s.mainBranchId,
        await firstLight(customerId),
      ).expect(201)
    ).body.application.id as string;
    const other = await onboard('DS112');

    for (const token of [other.owner, kandyDesk]) {
      const base = `/tenant/licence-applications/${id}`;
      await http()
        .get(base)
        .set(bearer(token))
        .set('X-Branch-Id', kandy)
        .expect(404);
      await http().get(`${base}/configuration`).set(bearer(token)).expect(404);
      await http()
        .get(`${base}/applicant-photo`)
        .set(bearer(token))
        .expect(404);
      await http()
        .patch(base)
        .set(bearer(token))
        .send({ existingLicence: null })
        .expect(404);
      await http()
        .post(`${base}/refresh-applicant-snapshot`)
        .set(bearer(token))
        .expect(404);
      await http()
        .put(`${base}/dmt-application-date`)
        .set(bearer(token))
        .send({ date: null })
        .expect(404);
      await http()
        .post(`${base}/cancel`)
        .set(bearer(token))
        .send({ reason: 'x' })
        .expect(404);
    }
    await http()
      .get(`/tenant/customers/${customerId}/licence-applications`)
      .set(bearer(other.owner))
      .expect(404);
    expect(
      (await prisma.licenceApplication.findUniqueOrThrow({ where: { id } }))
        .status,
    ).toBe('DRAFT');
  });

  it('records the DMT lodgement barcode: needs a date, unique in the school, open applications only', async () => {
    const s = await onboard('DS113');
    const kandy = await addBranch(s.owner, 'Kandy');
    const kandyDesk = await staff('DS113', s, 'FRONT_DESK', kandy);
    const appOf = async (token: string, branchId: string, nic: string) => {
      const customerId = await customer(token, branchId, {
        ...NIMAL,
        nicNumber: nic,
      });
      return (
        await create(token, branchId, await firstLight(customerId)).expect(201)
      ).body.application as { id: string; applicationNumber: string };
    };
    const main = await appOf(s.owner, s.mainBranchId, '912345678V');
    const second = await appOf(s.owner, s.mainBranchId, '199012345678');
    const kandyApp = await appOf(kandyDesk, kandy, '198812345679');
    const lodge = (token: string, id: string, body: object) =>
      http()
        .put(`/tenant/licence-applications/${id}/dmt-application-date`)
        .set(bearer(token))
        .send(body);
    const code =
      (status: number, expected: string) => (res: request.Response) => {
        expect(res.status).toBe(status);
        expect(res.body.code).toBe(expected);
      };

    // A barcode needs a lodged date; malformed ones are refused.
    await lodge(s.owner, main.id, { date: null, barcode: '16616916' }).expect(
      code(400, 'DMT_BARCODE_REQUIRES_DATE'),
    );
    await lodge(s.owner, main.id, {
      date: '2026-12-01',
      barcode: '1661A916',
    }).expect(code(400, 'INVALID_DMT_BARCODE'));

    // Set both in one save (spaces ignored); one audit entry per field.
    const set = await lodge(s.owner, main.id, {
      date: '2026-12-01',
      barcode: ' 1661 6916 ',
    }).expect(200);
    expect(set.body.application).toMatchObject({
      dmtApplicationDate: '2026-12-01',
      dmtBarcode: '16616916',
    });
    const audit = await prisma.tenantAuditLog.findFirstOrThrow({
      where: { action: 'LICENCE_APPLICATION_DMT_BARCODE_SET' },
    });
    expect(audit.metadata).toEqual({ from: null, to: '16616916' });
    expect(
      (
        await prisma.tenantAuditLog.findFirstOrThrow({
          where: { action: 'LICENCE_APPLICATION_DMT_DATE_SET' },
        })
      ).metadata,
    ).toEqual({ from: null, to: '2026-12-01' });

    // Omitting the barcode keeps it (the old body still works); the date
    // can't be cleared under it.
    const dateOnly = await lodge(s.owner, main.id, {
      date: '2026-12-02',
    }).expect(200);
    expect(dateOnly.body.application).toMatchObject({
      dmtApplicationDate: '2026-12-02',
      dmtBarcode: '16616916',
    });
    expect(
      await prisma.tenantAuditLog.count({
        where: { action: 'LICENCE_APPLICATION_DMT_DATE_SET' },
      }),
    ).toBe(2);
    await lodge(s.owner, main.id, { date: null }).expect(
      code(400, 'DMT_BARCODE_REQUIRES_DATE'),
    );
    // Saving the same values again changes nothing.
    const revision = dateOnly.body.application.revision as number;
    await lodge(s.owner, main.id, { date: '2026-12-02', barcode: '16616916' })
      .expect(200)
      .expect(({ body }) => expect(body.application.revision).toBe(revision));

    // Unique in the school: the holder's number only when it is visible.
    await lodge(s.owner, second.id, { date: '2026-12-01', barcode: '16616916' })
      .expect(code(409, 'DMT_BARCODE_ALREADY_USED'))
      .expect(({ body }) =>
        expect(body.details).toEqual({
          applicationNumber: main.applicationNumber,
        }),
      );
    await lodge(kandyDesk, kandyApp.id, {
      date: '2026-12-01',
      barcode: '16616916',
    })
      .expect(code(409, 'DMT_BARCODE_ALREADY_USED'))
      .expect(({ body }) => {
        expect(body.details).toBeUndefined();
        expect(body.message).not.toContain(main.applicationNumber);
      });
    // Another school may hold the same barcode.
    const other = await onboard('DS114');
    const otherApp = await appOf(other.owner, other.mainBranchId, '912345678V');
    await lodge(other.owner, otherApp.id, {
      date: '2026-12-01',
      barcode: '16616916',
    }).expect(200);

    // Found by an exact barcode search (only in the school).
    const found = await http()
      .get('/tenant/licence-applications')
      .set(bearer(s.owner))
      .set('X-Branch-Id', s.mainBranchId)
      .query({ search: '16616916' })
      .expect(200);
    expect(found.body).toMatchObject({
      total: 1,
      items: [{ id: main.id, dmtBarcode: '16616916' }],
    });

    // A branch-limited user's search stays in their branch.
    await http()
      .get('/tenant/licence-applications')
      .set(bearer(kandyDesk))
      .set('X-Branch-Id', kandy)
      .query({ search: '16616916' })
      .expect(200)
      .expect(({ body }) => expect(body.total).toBe(0));

    // Changing only the barcode (on an ACTIVE application) keeps the
    // revision: only the date feeds reviewed facts. Changing it frees the
    // old barcode.
    await prisma.licenceApplication.update({
      where: { id: main.id },
      data: { status: 'ACTIVE', activatedAt: new Date() },
    });
    await lodge(s.owner, main.id, {
      date: '2026-12-02',
      barcode: '16616917',
    })
      .expect(200)
      .expect(({ body }) => {
        expect(body.application).toMatchObject({
          status: 'ACTIVE',
          dmtBarcode: '16616917',
        });
        expect(body.application.revision).toBe(revision);
      });
    await lodge(s.owner, second.id, {
      date: '2026-12-01',
      barcode: '16616916',
    }).expect(200);
    // A blank barcode (an emptied input) clears it, like null.
    await lodge(s.owner, main.id, { date: '2026-12-02', barcode: '  ' })
      .expect(200)
      .expect(({ body }) => expect(body.application.dmtBarcode).toBeNull());

    // Closed applications are read-only; the barcode stays unique.
    await http()
      .post(`/tenant/licence-applications/${second.id}/cancel`)
      .set(bearer(s.owner))
      .send({ reason: 'Duplicate' })
      .expect(200);
    await lodge(s.owner, second.id, {
      date: '2026-12-01',
      barcode: null,
    }).expect(code(409, 'INVALID_APPLICATION_TRANSITION'));
    await lodge(s.owner, main.id, {
      date: '2026-12-02',
      barcode: '16616916',
    }).expect(code(409, 'DMT_BARCODE_ALREADY_USED'));

    // Another school's staff can't reach it.
    await lodge(other.owner, main.id, {
      date: '2026-12-02',
      barcode: '22222222',
    }).expect(404);
  });

  it('colour labels: idempotent per-colour changes, any status, list filter, permissions and isolation', async () => {
    const s = await onboard('DS115');
    const kandy = await addBranch(s.owner, 'Kandy');
    const kandyDesk = await staff('DS115', s, 'FRONT_DESK', kandy);
    const instructor = await staff('DS115', s, 'INSTRUCTOR');
    const accountant = await staff('DS115', s, 'ACCOUNTANT');
    const appOf = async (token: string, branchId: string, nic: string) => {
      const customerId = await customer(token, branchId, {
        ...NIMAL,
        nicNumber: nic,
      });
      return (
        await create(token, branchId, await firstLight(customerId)).expect(201)
      ).body.application as { id: string; applicationNumber: string };
    };
    const first = await appOf(s.owner, s.mainBranchId, '912345678V');
    const second = await appOf(s.owner, s.mainBranchId, '199012345678');
    const third = await appOf(s.owner, s.mainBranchId, '198812345679');
    const kandyApp = await appOf(kandyDesk, kandy, '197512345678');
    const label = (token: string, id: string, body: object) =>
      http()
        .patch(`/tenant/licence-applications/${id}/labels`)
        .set(bearer(token))
        .send(body);
    const code =
      (status: number, expected: string) => (res: request.Response) => {
        expect(res.status).toBe(status);
        expect(res.body.code).toBe(expected);
      };
    const audits = () =>
      prisma.tenantAuditLog.findMany({
        where: {
          action: 'LICENCE_APPLICATION_LABEL_CHANGED',
          targetId: first.id,
        },
        orderBy: { createdAt: 'asc' },
      });

    // New applications have no labels.
    await detail(s.owner, first.id)
      .expect(200)
      .expect(({ body }) => expect(body.application.labels).toEqual([]));

    // Added in any order, returned in canonical order.
    await label(s.owner, first.id, { color: 'YELLOW', selected: true })
      .expect(200)
      .expect(({ body }) => expect(body).toEqual({ labels: ['YELLOW'] }));
    await label(s.owner, first.id, { color: 'RED', selected: true })
      .expect(200)
      .expect(({ body }) =>
        expect(body).toEqual({ labels: ['RED', 'YELLOW'] }),
      );
    // A retry is a no-op: no second audit entry.
    await label(s.owner, first.id, { color: 'RED', selected: true })
      .expect(200)
      .expect(({ body }) =>
        expect(body).toEqual({ labels: ['RED', 'YELLOW'] }),
      );
    // Removing an absent colour is a no-op too.
    await label(s.owner, first.id, { color: 'BLUE', selected: false })
      .expect(200)
      .expect(({ body }) =>
        expect(body).toEqual({ labels: ['RED', 'YELLOW'] }),
      );
    expect((await audits()).map((a) => a.metadata)).toEqual([
      { color: 'YELLOW', selected: true, from: [], to: ['YELLOW'] },
      { color: 'RED', selected: true, from: ['YELLOW'], to: ['RED', 'YELLOW'] },
    ]);
    await label(s.owner, first.id, { color: 'YELLOW', selected: false })
      .expect(200)
      .expect(({ body }) => expect(body).toEqual({ labels: ['RED'] }));
    await label(s.owner, second.id, { color: 'BLUE', selected: true }).expect(
      200,
    );
    await label(s.owner, second.id, { color: 'GREEN', selected: true }).expect(
      200,
    );
    // Labels never touch the revision.
    const before = await detail(s.owner, first.id).expect(200);
    expect(before.body.application).toMatchObject({
      labels: ['RED'],
      revision: 1,
      status: 'DRAFT',
    });

    // Boundary validation.
    await label(s.owner, first.id, { color: 'ORANGE', selected: true }).expect(
      400,
    );
    await label(s.owner, first.id, { color: 'RED', selected: 'true' }).expect(
      400,
    );
    await label(s.owner, first.id, { color: 'RED' }).expect(400);
    await label(s.owner, first.id, {
      color: 'RED',
      selected: true,
      labels: ['BLUE'],
    }).expect(400);

    // List rows carry labels; the filter is OR, combines with others, and
    // the totals follow it.
    const list = (query: Record<string, unknown>, token = s.owner) =>
      http()
        .get('/tenant/licence-applications')
        .set(bearer(token))
        .set('X-Branch-Id', s.mainBranchId)
        .query(query);
    const ids = (body: { items: { id: string }[] }) =>
      body.items.map((i) => i.id).sort();
    // Another branch's labelled application never shows in this branch.
    await label(kandyDesk, kandyApp.id, { color: 'RED', selected: true })
      .expect(200)
      .expect(({ body }) => expect(body).toEqual({ labels: ['RED'] }));
    await list({ labels: 'RED' })
      .expect(200)
      .expect(({ body }) => {
        expect(body.total).toBe(1);
        expect(body.items[0]).toMatchObject({ id: first.id, labels: ['RED'] });
      });
    await list({ labels: 'red,BLUE,red' })
      .expect(200)
      .expect(({ body }) => {
        expect(body.total).toBe(2);
        expect(ids(body)).toEqual([first.id, second.id].sort());
      });
    await http()
      .get('/tenant/licence-applications?labels=RED&labels=GREEN')
      .set(bearer(s.owner))
      .set('X-Branch-Id', s.mainBranchId)
      .expect(200)
      .expect(({ body }) => expect(body.total).toBe(2));
    await list({ labels: 'RED,BLUE', pageSize: 1 })
      .expect(200)
      .expect(({ body }) => {
        expect(body.total).toBe(2);
        expect(body.items).toHaveLength(1);
      });
    await list({ labels: '' })
      .expect(200)
      .expect(({ body }) => expect(body.total).toBe(3));
    await list({ labels: 'PURPLE' })
      .expect(200)
      .expect(({ body }) => expect(body.total).toBe(0));
    await list({ labels: 'RED,ORANGE' }).expect(400);
    await list({ labels: 'RED,BLUE', search: second.applicationNumber })
      .expect(200)
      .expect(({ body }) => expect(ids(body)).toEqual([second.id]));
    await list({ labels: 'RED,BLUE', status: 'CLOSED' })
      .expect(200)
      .expect(({ body }) => expect(body.total).toBe(0));
    // Unlabelled applications are not matched by a filter.
    expect(
      (await list({ labels: 'RED,GREEN,BLUE,PURPLE,YELLOW' }).expect(200)).body
        .items,
    ).not.toContainEqual(expect.objectContaining({ id: third.id }));

    // The customer's history carries them too.
    const firstCustomer = (
      await prisma.licenceApplication.findUniqueOrThrow({
        where: { id: first.id },
      })
    ).customerId;
    await http()
      .get(`/tenant/customers/${firstCustomer}/licence-applications`)
      .set(bearer(s.owner))
      .expect(200)
      .expect(({ body }) =>
        expect(JSON.stringify(body)).toContain('"labels":["RED"]'),
      );

    // View-only roles can read but not change labels.
    for (const token of [instructor, accountant]) {
      await label(token, first.id, { color: 'BLUE', selected: true }).expect(
        code(403, 'TENANT_PERMISSION_DENIED'),
      );
    }
    await detail(instructor, first.id)
      .expect(200)
      .expect(({ body }) => expect(body.application.labels).toEqual(['RED']));

    // Another branch's user and another school get 404.
    await label(kandyDesk, first.id, { color: 'BLUE', selected: true }).expect(
      code(404, 'APPLICATION_NOT_FOUND'),
    );
    const other = await onboard('DS116');
    await label(other.owner, first.id, {
      color: 'BLUE',
      selected: true,
    }).expect(code(404, 'APPLICATION_NOT_FOUND'));

    // Closed applications can still be labelled; nothing else moves.
    await http()
      .post(`/tenant/licence-applications/${second.id}/cancel`)
      .set(bearer(s.owner))
      .send({ reason: 'Duplicate' })
      .expect(200);
    const closed = (await detail(s.owner, second.id).expect(200)).body
      .application;
    await label(s.owner, second.id, { color: 'PURPLE', selected: true })
      .expect(200)
      .expect(({ body }) =>
        expect(body).toEqual({ labels: ['GREEN', 'BLUE', 'PURPLE'] }),
      );
    const after = (await detail(s.owner, second.id).expect(200)).body
      .application;
    expect(after).toMatchObject({
      status: 'CANCELLED',
      revision: closed.revision,
      finalizedAt: closed.finalizedAt,
      labels: ['GREEN', 'BLUE', 'PURPLE'],
    });

    // A closed branch refuses label changes like any other change.
    await http()
      .post(`/tenant/licence-applications/${kandyApp.id}/cancel`)
      .set(bearer(s.owner))
      .send({ reason: 'Branch closing' })
      .expect(200);
    await http()
      .post(`/tenant/branches/${kandy}/close`)
      .set(bearer(s.owner))
      .expect(200);
    await label(s.owner, kandyApp.id, {
      color: 'BLUE',
      selected: true,
    }).expect(code(409, 'BRANCH_CLOSED'));
  });

  it('keeps a suspended school read-only', async () => {
    const s = await onboard('DS108');
    const customerId = await customer(s.owner, s.mainBranchId);
    const id = (
      await create(
        s.owner,
        s.mainBranchId,
        await firstLight(customerId),
      ).expect(201)
    ).body.application.id as string;
    await http()
      .post(`/platform/tenants/${s.tenantId}/suspend`)
      .set(bearer(adminToken))
      .send({ reason: 'COMPLIANCE' })
      .expect(200);
    await detail(s.owner, id).expect(200);
    await http()
      .post(`/tenant/licence-applications/${id}/cancel`)
      .set(bearer(s.owner))
      .send({ reason: 'x' })
      .expect(403)
      .expect(({ body }) => expect(body.code).toBe('TENANT_SUSPENDED'));
  });
});
