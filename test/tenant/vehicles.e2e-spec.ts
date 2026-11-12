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
  createPlanPrice,
  createPricePlan,
} from '../support/tenancy-fixtures.js';

const ADMIN_PASSWORD = 'Fixture-Password-1';
const TEMP = 'Owner-Temp-Pass-1';
const REAL = 'Owner-Real-Pass-1';
const STAFF_TEMP = 'Staff-Temp-Pass-1';
const STAFF_REAL = 'Staff-Real-Pass-1';

const GRADE_C_LICENCE = {
  licenceNumber: 'DS/WP/0042',
  grade: 'C',
  issuedOn: '2026-01-15',
  expiresOn: '2028-01-14',
};

const CAR = {
  registrationNumber: 'caa 3250',
  vehicleClass: 'b',
  make: 'Toyota',
  model: 'Vitz',
  year: 2018,
  transmission: 'MANUAL',
  hasDualControls: true,
  revenueLicenceNumber: 'RL-123',
  revenueLicenceExpiresOn: '2027-06-30',
  insuranceProvider: 'Ceylinco',
  insurancePolicyNumber: 'POL-9',
  insuranceExpiresOn: '2027-06-30',
};

interface Person {
  id: string;
  token: string;
}

describe('Vehicles (e2e)', () => {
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

  /** MAX_VEHICLES null = unlimited. */
  async function setUpPlan(maxVehicles: number | null) {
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
    await prisma.planLimit.create({
      data: {
        planId: plan.id,
        code: PlanLimitCode.MAX_VEHICLES,
        value: maxVehicles,
      },
    });
  }

  function login(dsCode: string, email: string, password: string) {
    return http().post('/tenant/auth/login').send({ dsCode, email, password });
  }

  async function firstLogin(
    dsCode: string,
    email: string,
    temp: string,
    real: string,
  ): Promise<Person> {
    const first = await login(dsCode, email, temp).expect(200);
    await http()
      .post('/tenant/auth/change-password')
      .set(bearer(first.body.accessToken))
      .send({ currentPassword: temp, newPassword: real })
      .expect(204);
    const token = (await login(dsCode, email, real).expect(200)).body
      .accessToken as string;
    const me = await http().get('/tenant/auth/me').set(bearer(token));
    return { id: me.body.user.id as string, token };
  }

  /** A school whose Main Branch is Grade C (offers A1, A, B1, B, G). */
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
    const owner = await firstLogin(dsCode, 'owner@school.lk', TEMP, REAL);
    const me = await http().get('/tenant/auth/me').set(bearer(owner.token));
    const mainBranchId = me.body.user.defaultBranchId as string;
    await http()
      .post(`/tenant/branches/${mainBranchId}/licence`)
      .set(bearer(owner.token))
      .send(GRADE_C_LICENCE)
      .expect(201);
    return { owner, mainBranchId };
  }

  async function addBranch(token: string, name: string): Promise<string> {
    return (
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
  }

  async function staff(
    dsCode: string,
    ownerToken: string,
    email: string,
    role: string,
    branchId: string,
  ): Promise<Person> {
    await http()
      .post('/tenant/staff')
      .set(bearer(ownerToken))
      .send({
        fullName: 'Staff',
        temporaryPassword: STAFF_TEMP,
        email,
        role,
        branchAccess: 'SELECTED',
        branchIds: [branchId],
        defaultBranchId: branchId,
      })
      .expect(201);
    return firstLogin(dsCode, email, STAFF_TEMP, STAFF_REAL);
  }

  function register(token: string, branchId: string, body: object) {
    return http()
      .post('/tenant/vehicles')
      .set(bearer(token))
      .set('X-Branch-Id', branchId)
      .send(body);
  }

  function list(token: string, branchId: string) {
    return http()
      .get('/tenant/vehicles')
      .set(bearer(token))
      .set('X-Branch-Id', branchId);
  }

  it('registers, edits, retires and tracks the odometer of a vehicle', async () => {
    await setUpPlan(null);
    const { owner, mainBranchId } = await onboard('DS1');

    const created = await register(owner.token, mainBranchId, {
      ...CAR,
      initialOdometerKm: 54_500,
    }).expect(201);
    const id = created.body.id as string;
    expect(created.body).toMatchObject({
      registrationNumber: 'CAA-3250',
      ownershipType: 'TENANT_OWNED',
      homeBranch: { id: mainBranchId, status: 'ACTIVE' },
      vehicleClass: { code: 'B' },
      status: 'ACTIVE',
      currentOdometerKm: 54_500,
      revenueLicence: { number: 'RL-123', expiresOn: '2027-06-30' },
      insurance: { provider: 'Ceylinco', expiresOn: '2027-06-30' },
      readiness: { usable: true, blockers: [], warnings: [] },
      canOperate: true,
      canManage: true,
    });

    // One physical vehicle per registration, whatever the formatting.
    await register(owner.token, mainBranchId, {
      ...CAR,
      registrationNumber: 'CAA3250',
    })
      .expect(409)
      .expect(({ body }) =>
        expect(body.code).toBe('VEHICLE_REGISTRATION_TAKEN'),
      );
    await register(owner.token, mainBranchId, {
      ...CAR,
      registrationNumber: 'WP CAA-3251',
    })
      .expect(400)
      .expect(({ body }) =>
        expect(body.code).toBe('INVALID_REGISTRATION_NUMBER'),
      );
    // A Grade C branch does not offer CE.
    await register(owner.token, mainBranchId, {
      ...CAR,
      registrationNumber: 'LH-1234',
      vehicleClass: 'CE',
    })
      .expect(409)
      .expect(({ body }) =>
        expect(body.code).toBe('VEHICLE_CLASS_NOT_OFFERED'),
      );
    await http()
      .post('/tenant/vehicles')
      .set(bearer(owner.token))
      .send({ ...CAR, registrationNumber: '65-1234' })
      .expect(400)
      .expect(({ body }) => expect(body.code).toBe('BRANCH_REQUIRED'));

    const listed = await list(owner.token, mainBranchId).expect(200);
    expect(listed.body).toMatchObject({ total: 1, page: 1, pageSize: 20 });
    expect(listed.body.items[0].id).toBe(id);
    expect(listed.body.classes).toEqual([
      { code: 'B', name: expect.any(String), count: 1 },
    ]);

    // The class facet lists every class in the fleet, ignoring the class
    // filter and paging (status/search still apply).
    await register(owner.token, mainBranchId, {
      ...CAR,
      registrationNumber: 'GM-1234',
      vehicleClass: 'A',
    }).expect(201);
    const filtered = await http()
      .get('/tenant/vehicles?vehicleClass=b&pageSize=1')
      .set(bearer(owner.token))
      .set('X-Branch-Id', mainBranchId)
      .expect(200);
    expect(filtered.body.total).toBe(1);
    expect(
      filtered.body.classes.map((c: { code: string; count: number }) => [
        c.code,
        c.count,
      ]),
    ).toEqual([
      ['A', 1],
      ['B', 1],
    ]);
    const searched = await http()
      .get('/tenant/vehicles?search=gm')
      .set(bearer(owner.token))
      .set('X-Branch-Id', mainBranchId)
      .expect(200);
    expect(searched.body.classes.map((c: { code: string }) => c.code)).toEqual([
      'A',
    ]);

    // Edit: clearing insurance turns into a warning, never a blocker.
    const edited = await http()
      .patch(`/tenant/vehicles/${id}`)
      .set(bearer(owner.token))
      .send({ model: 'Yaris', insuranceExpiresOn: null })
      .expect(200);
    expect(edited.body).toMatchObject({
      model: 'Yaris',
      insurance: { expiresOn: null },
      readiness: {
        usable: true,
        warnings: [{ code: 'INSURANCE_NOT_RECORDED' }],
      },
    });

    // Status is separate from retirement.
    const maintenance = await http()
      .post(`/tenant/vehicles/${id}/status`)
      .set(bearer(owner.token))
      .send({ status: 'MAINTENANCE' })
      .expect(200);
    expect(maintenance.body.readiness).toMatchObject({
      usable: false,
      blockers: [{ code: 'VEHICLE_IN_MAINTENANCE' }],
    });
    await http()
      .post(`/tenant/vehicles/${id}/status`)
      .set(bearer(owner.token))
      .send({ status: 'RETIRED' })
      .expect(400);

    // Odometer: forwards only; corrections are explicit and kept.
    await http()
      .post(`/tenant/vehicles/${id}/odometer`)
      .set(bearer(owner.token))
      .send({ readingKm: 54_400 })
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe('ODOMETER_DECREASE'));
    await http()
      .post(`/tenant/vehicles/${id}/odometer`)
      .set(bearer(owner.token))
      .send({ readingKm: 54_581, notes: 'After driving test' })
      .expect(201)
      .expect(({ body }) => expect(body.currentOdometerKm).toBe(54_581));
    await http()
      .post(`/tenant/vehicles/${id}/odometer`)
      .set(bearer(owner.token))
      .send({ readingKm: 55_000, recordedAt: '2030-01-01T00:00:00.000Z' })
      .expect(400)
      .expect(({ body }) => expect(body.code).toBe('ODOMETER_IN_FUTURE'));
    await http()
      .post(`/tenant/vehicles/${id}/odometer/corrections`)
      .set(bearer(owner.token))
      .send({ readingKm: 54_480 })
      .expect(400);
    await http()
      .post(`/tenant/vehicles/${id}/odometer/corrections`)
      .set(bearer(owner.token))
      .send({ readingKm: 54_480, notes: 'Typo in the last reading' })
      .expect(201)
      .expect(({ body }) => expect(body.currentOdometerKm).toBe(54_480));
    const history = await http()
      .get(`/tenant/vehicles/${id}/odometer`)
      .set(bearer(owner.token))
      .expect(200);
    expect(history.body.total).toBe(3);
    expect(
      history.body.items.map((r: { sourceType: string }) => r.sourceType),
    ).toEqual(['CORRECTION', 'MANUAL', 'INITIAL']);
    expect(history.body.items[0].recordedBy).toEqual({
      id: owner.id,
      fullName: 'Owner',
    });

    // Retired vehicles are read-only until reactivated.
    await http()
      .post(`/tenant/vehicles/${id}/retire`)
      .set(bearer(owner.token))
      .expect(200)
      .expect(({ body }) => {
        expect(body.status).toBe('RETIRED');
        expect(body.canOperate).toBe(false);
      });
    await http()
      .patch(`/tenant/vehicles/${id}`)
      .set(bearer(owner.token))
      .send({ model: 'Aqua' })
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe('VEHICLE_RETIRED'));
    await http()
      .post(`/tenant/vehicles/${id}/retire`)
      .set(bearer(owner.token))
      .expect(409);
    await http()
      .post(`/tenant/vehicles/${id}/reactivate`)
      .set(bearer(owner.token))
      .expect(200)
      .expect(({ body }) => expect(body.status).toBe('ACTIVE'));

    const actions = (
      await prisma.tenantAuditLog.findMany({
        where: { targetId: id },
        select: { action: true },
      })
    ).map((a) => a.action);
    expect(actions.sort()).toEqual(
      [
        'VEHICLE_CREATED',
        'VEHICLE_UPDATED',
        'VEHICLE_STATUS_CHANGED',
        'VEHICLE_ODOMETER_RECORDED',
        'VEHICLE_ODOMETER_CORRECTED',
        'VEHICLE_RETIRED',
        'VEHICLE_REACTIVATED',
      ].sort(),
    );
  });

  it('transfers between branches that offer the class; a branch with vehicles cannot close', async () => {
    await setUpPlan(null);
    const { owner, mainBranchId } = await onboard('DS1');
    const kandyId = await addBranch(owner.token, 'Kandy');

    // A branch without a licence offers nothing yet.
    await register(owner.token, kandyId, CAR)
      .expect(409)
      .expect(({ body }) =>
        expect(body.code).toBe('BRANCH_PROFILE_INCOMPLETE'),
      );
    const id = (await register(owner.token, mainBranchId, CAR).expect(201)).body
      .id as string;
    await http()
      .post(`/tenant/vehicles/${id}/transfer`)
      .set(bearer(owner.token))
      .send({ branchId: kandyId })
      .expect(409)
      .expect(({ body }) =>
        expect(body.code).toBe('BRANCH_PROFILE_INCOMPLETE'),
      );
    await http()
      .post(`/tenant/branches/${kandyId}/licence`)
      .set(bearer(owner.token))
      .send(GRADE_C_LICENCE)
      .expect(201);
    await http()
      .post(`/tenant/vehicles/${id}/transfer`)
      .set(bearer(owner.token))
      .send({ branchId: kandyId })
      .expect(200)
      .expect(({ body }) => expect(body.homeBranch.id).toBe(kandyId));
    expect((await list(owner.token, mainBranchId)).body.total).toBe(0);
    expect((await list(owner.token, kandyId)).body.total).toBe(1);

    // Kandy stops offering B: the vehicle stays, flagged.
    await http()
      .put(`/tenant/branches/${kandyId}/vehicle-classes`)
      .set(bearer(owner.token))
      .send({ codes: ['A1'] })
      .expect(200);
    const flagged = await http()
      .get(`/tenant/vehicles/${id}`)
      .set(bearer(owner.token))
      .expect(200);
    expect(flagged.body.readiness).toMatchObject({
      usable: false,
      blockers: [{ code: 'VEHICLE_CLASS_NOT_OFFERED' }],
    });

    await http()
      .post(`/tenant/branches/${kandyId}/close`)
      .set(bearer(owner.token))
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe('BRANCH_HAS_VEHICLES'));
    await http()
      .post(`/tenant/vehicles/${id}/retire`)
      .set(bearer(owner.token))
      .expect(200);
    await http()
      .post(`/tenant/branches/${kandyId}/close`)
      .set(bearer(owner.token))
      .expect(200);
    // A retired vehicle of a closed branch cannot come back there.
    await http()
      .post(`/tenant/vehicles/${id}/reactivate`)
      .set(bearer(owner.token))
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe('BRANCH_CLOSED'));
  });

  it('counts non-retired fleet vehicles against MAX_VEHICLES', async () => {
    await setUpPlan(1);
    const { owner, mainBranchId } = await onboard('DS1');
    const first = (await register(owner.token, mainBranchId, CAR).expect(201))
      .body.id as string;
    const second = { ...CAR, registrationNumber: 'GM-1234' };
    await register(owner.token, mainBranchId, second)
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe('PLAN_LIMIT_REACHED'));
    // A vehicle in maintenance still uses its seat.
    await http()
      .post(`/tenant/vehicles/${first}/status`)
      .set(bearer(owner.token))
      .send({ status: 'MAINTENANCE' })
      .expect(200);
    await register(owner.token, mainBranchId, second).expect(409);
    await http()
      .post(`/tenant/vehicles/${first}/retire`)
      .set(bearer(owner.token))
      .expect(200);
    await register(owner.token, mainBranchId, second).expect(201);
    await http()
      .post(`/tenant/vehicles/${first}/reactivate`)
      .set(bearer(owner.token))
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe('PLAN_LIMIT_REACHED'));
  });

  it('lets every role do day-to-day work but only managers change the fleet, per branch', async () => {
    await setUpPlan(null);
    const { owner, mainBranchId } = await onboard('DS1');
    const kandyId = await addBranch(owner.token, 'Kandy');
    const id = (await register(owner.token, mainBranchId, CAR).expect(201)).body
      .id as string;

    for (const [email, role] of [
      ['desk@school.lk', 'FRONT_DESK'],
      ['nimal@school.lk', 'INSTRUCTOR'],
      ['acc@school.lk', 'ACCOUNTANT'],
    ] as const) {
      const person = await staff('DS1', owner.token, email, role, mainBranchId);
      const listed = await list(person.token, mainBranchId).expect(200);
      expect(listed.body.items[0]).toMatchObject({
        canOperate: true,
        canManage: false,
      });
      await http()
        .post(`/tenant/vehicles/${id}/odometer`)
        .set(bearer(person.token))
        .send({ readingKm: 1000 })
        .expect(201);
      await http()
        .patch(`/tenant/vehicles/${id}`)
        .set(bearer(person.token))
        .send({ revenueLicenceExpiresOn: '2027-12-31' })
        .expect(200);
      await register(person.token, mainBranchId, {
        ...CAR,
        registrationNumber: 'YL-4567',
      })
        .expect(403)
        .expect(({ body }) =>
          expect(body.code).toBe('TENANT_PERMISSION_DENIED'),
        );
      for (const action of ['retire', 'reactivate']) {
        await http()
          .post(`/tenant/vehicles/${id}/${action}`)
          .set(bearer(person.token))
          .expect(403);
      }
      await http()
        .post(`/tenant/vehicles/${id}/transfer`)
        .set(bearer(person.token))
        .send({ branchId: kandyId })
        .expect(403);
    }

    // A branch manager of Kandy cannot reach a Main Branch vehicle.
    const kandyManager = await staff(
      'DS1',
      owner.token,
      'manager@school.lk',
      'BRANCH_MANAGER',
      kandyId,
    );
    await http()
      .get(`/tenant/vehicles/${id}`)
      .set(bearer(kandyManager.token))
      .expect(404)
      .expect(({ body }) => expect(body.code).toBe('VEHICLE_NOT_FOUND'));
    await http()
      .post(`/tenant/vehicles/${id}/retire`)
      .set(bearer(kandyManager.token))
      .expect(404);

    // Another school may register the same plate and cannot see this one.
    const { owner: other, mainBranchId: otherMain } = await onboard('DS2');
    await register(other.token, otherMain, CAR).expect(201);
    await http()
      .get(`/tenant/vehicles/${id}`)
      .set(bearer(other.token))
      .expect(404);
    await http()
      .post(`/tenant/vehicles/${id}/odometer`)
      .set(bearer(other.token))
      .send({ readingKm: 99_999 })
      .expect(404);
  });
});
