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

const CAR = {
  registrationNumber: 'CAA-3250',
  vehicleClass: 'B',
  make: 'Toyota',
  model: 'Vitz',
  initialOdometerKm: 50_000,
};

interface Person {
  id: string;
  token: string;
}

/** A calendar date `days` from today (UTC), as YYYY-MM-DD. */
function daysFromNow(days: number): string {
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

describe('Vehicle maintenance (e2e)', () => {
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
      PlanLimitCode.MAX_VEHICLES,
    ]) {
      await prisma.planLimit.create({
        data: { planId: plan.id, code, value: null },
      });
    }
  });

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

  /** A school with a Grade C Main Branch and one car at 50,000 km. */
  async function school(dsCode: string) {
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
      .send({
        licenceNumber: 'DS/WP/0042',
        grade: 'C',
        issuedOn: '2026-01-15',
        expiresOn: '2028-01-14',
      })
      .expect(201);
    const vehicleId = (
      await http()
        .post('/tenant/vehicles')
        .set(bearer(owner.token))
        .set('X-Branch-Id', mainBranchId)
        .send(CAR)
        .expect(201)
    ).body.id as string;
    return { owner, mainBranchId, vehicleId };
  }

  async function staff(
    ownerToken: string,
    email: string,
    role: string,
    branchId: string,
  ): Promise<Person> {
    await http()
      .post('/tenant/staff')
      .set(bearer(ownerToken))
      .send({
        fullName: 'Desk Clerk',
        temporaryPassword: STAFF_TEMP,
        email,
        role,
        branchAccess: 'SELECTED',
        branchIds: [branchId],
        defaultBranchId: branchId,
      })
      .expect(201);
    return firstLogin('DS1', email, STAFF_TEMP, STAFF_REAL);
  }

  const maintenance = (vehicleId: string) =>
    `/tenant/vehicles/${vehicleId}/maintenance`;

  it('records services, feeds the odometer and warns before the next service', async () => {
    const { owner, mainBranchId, vehicleId } = await school('DS1');
    const desk = await staff(
      owner.token,
      'desk@school.lk',
      'FRONT_DESK',
      mainBranchId,
    );

    // Front desk records a service: km becomes the current odometer.
    const serviced = await http()
      .post(maintenance(vehicleId))
      .set(bearer(desk.token))
      .send({
        maintenanceType: 'ROUTINE_SERVICE',
        description: 'Oil and filter change',
        odometerKm: 54_700,
        serviceProvider: 'Auto Care',
        cost: '15000',
        nextServiceOdometerKm: 55_000,
        nextServiceDate: daysFromNow(90),
      })
      .expect(201);
    expect(serviced.body).toMatchObject({
      record: {
        maintenanceType: 'ROUTINE_SERVICE',
        odometerKm: 54_700,
        cost: '15000.00',
        nextServiceOdometerKm: 55_000,
        recordedBy: { id: desk.id, fullName: 'Desk Clerk' },
      },
      odometerRecorded: true,
      vehicle: {
        currentOdometerKm: 54_700,
        status: 'ACTIVE',
        service: {
          lastServiceType: 'ROUTINE_SERVICE',
          nextServiceOdometerKm: 55_000,
          kmUntilService: 300,
        },
        readiness: {
          usable: true,
          warnings: expect.arrayContaining([
            expect.objectContaining({
              code: 'SERVICE_DUE_SOON',
              kmLeft: 300,
              dueAtKm: 55_000,
            }),
          ]),
        },
      },
    });
    const recordId = serviced.body.record.id as string;
    const history = await http()
      .get(`/tenant/vehicles/${vehicleId}/odometer`)
      .set(bearer(desk.token))
      .expect(200);
    expect(history.body.items[0]).toMatchObject({
      sourceType: 'MAINTENANCE',
      sourceId: recordId,
      readingKm: 54_700,
    });

    // A later reading past the due km: overdue (still usable).
    const overdue = await http()
      .post(`/tenant/vehicles/${vehicleId}/odometer`)
      .set(bearer(desk.token))
      .send({ readingKm: 55_100 })
      .expect(201);
    expect(overdue.body.readiness).toMatchObject({
      usable: true,
      warnings: expect.arrayContaining([
        expect.objectContaining({ code: 'SERVICE_OVERDUE', kmOverdue: 100 }),
      ]),
    });

    // A repair without next-service fields keeps the service plan.
    const repaired = await http()
      .post(maintenance(vehicleId))
      .set(bearer(desk.token))
      .send({ maintenanceType: 'REPAIR', description: 'Replaced wiper' })
      .expect(201);
    expect(repaired.body.odometerRecorded).toBe(false);
    expect(repaired.body.vehicle.service).toMatchObject({
      lastServiceType: 'ROUTINE_SERVICE',
      nextServiceOdometerKm: 55_000,
      kmUntilService: -100,
    });

    // A "now" km below the current odometer is rejected.
    await http()
      .post(maintenance(vehicleId))
      .set(bearer(desk.token))
      .send({
        maintenanceType: 'INSPECTION',
        description: 'Brake check',
        odometerKm: 55_000,
      })
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe('ODOMETER_DECREASE'));

    // A backdated record keeps its km on the record only.
    const backdated = await http()
      .post(maintenance(vehicleId))
      .set(bearer(desk.token))
      .send({
        maintenanceType: 'INSPECTION',
        description: 'Annual inspection (entered late)',
        performedAt: '2026-01-10T09:00:00.000Z',
        odometerKm: 40_000,
      })
      .expect(201);
    expect(backdated.body).toMatchObject({
      odometerRecorded: false,
      record: { odometerKm: 40_000 },
      vehicle: { currentOdometerKm: 55_100 },
    });

    // Validation.
    await http()
      .post(maintenance(vehicleId))
      .set(bearer(desk.token))
      .send({
        maintenanceType: 'ROUTINE_SERVICE',
        description: 'x',
        odometerKm: 55_200,
        nextServiceOdometerKm: 55_100,
      })
      .expect(400)
      .expect(({ body }) => expect(body.code).toBe('INVALID_NEXT_SERVICE'));
    await http()
      .post(maintenance(vehicleId))
      .set(bearer(desk.token))
      .send({
        maintenanceType: 'REPAIR',
        description: 'x',
        performedAt: '2030-01-01T00:00:00.000Z',
      })
      .expect(400)
      .expect(({ body }) => expect(body.code).toBe('MAINTENANCE_IN_FUTURE'));
    await http()
      .post(maintenance(vehicleId))
      .set(bearer(desk.token))
      .send({ maintenanceType: 'REPAIR', description: 'x', cost: '12.345' })
      .expect(400);

    // Edits: editable fields only, audited.
    const edited = await http()
      .patch(`${maintenance(vehicleId)}/${recordId}`)
      .set(bearer(desk.token))
      .send({ cost: '16500.50', serviceProvider: null })
      .expect(200);
    expect(edited.body.record).toMatchObject({
      cost: '16500.50',
      serviceProvider: null,
      odometerKm: 54_700,
    });
    await http()
      .patch(`${maintenance(vehicleId)}/${recordId}`)
      .set(bearer(desk.token))
      .send({ odometerKm: 1 })
      .expect(400);

    const list = await http()
      .get(`${maintenance(vehicleId)}?type=INSPECTION`)
      .set(bearer(owner.token))
      .expect(200);
    expect(list.body.total).toBe(1);
    const all = await http()
      .get(maintenance(vehicleId))
      .set(bearer(owner.token))
      .expect(200);
    expect(
      all.body.items.map((r: { maintenanceType: string }) => r.maintenanceType),
    ).toEqual(['REPAIR', 'ROUTINE_SERVICE', 'INSPECTION']);

    const actions = (
      await prisma.tenantAuditLog.findMany({
        where: { targetId: vehicleId, action: { startsWith: 'VEHICLE_MAINT' } },
        select: { action: true },
      })
    ).map((a) => a.action);
    expect(actions.sort()).toEqual([
      'VEHICLE_MAINTENANCE_RECORDED',
      'VEHICLE_MAINTENANCE_RECORDED',
      'VEHICLE_MAINTENANCE_RECORDED',
      'VEHICLE_MAINTENANCE_UPDATED',
    ]);
  });

  it('keeps maintenance to reachable, non-retired vehicles of the school', async () => {
    const { owner, vehicleId } = await school('DS1');
    const kandyId = (
      await http()
        .post('/tenant/branches')
        .set(bearer(owner.token))
        .send({
          name: 'Kandy',
          address: '5 Peradeniya Road',
          district: 'KANDY',
          phone: '0812223333',
        })
        .expect(201)
    ).body.id as string;
    const kandyManager = await staff(
      owner.token,
      'manager@school.lk',
      'BRANCH_MANAGER',
      kandyId,
    );
    await http()
      .get(maintenance(vehicleId))
      .set(bearer(kandyManager.token))
      .expect(404);
    await http()
      .post(maintenance(vehicleId))
      .set(bearer(kandyManager.token))
      .send({ maintenanceType: 'REPAIR', description: 'x' })
      .expect(404)
      .expect(({ body }) => expect(body.code).toBe('VEHICLE_NOT_FOUND'));

    const { owner: other } = await school('DS2');
    await http()
      .post(maintenance(vehicleId))
      .set(bearer(other.token))
      .send({ maintenanceType: 'REPAIR', description: 'x' })
      .expect(404);

    await http()
      .patch(`${maintenance(vehicleId)}/${crypto.randomUUID()}`)
      .set(bearer(owner.token))
      .send({ notes: 'x' })
      .expect(404)
      .expect(({ body }) =>
        expect(body.code).toBe('MAINTENANCE_RECORD_NOT_FOUND'),
      );

    await http()
      .post(`/tenant/vehicles/${vehicleId}/retire`)
      .set(bearer(owner.token))
      .expect(200);
    await http()
      .post(maintenance(vehicleId))
      .set(bearer(owner.token))
      .send({ maintenanceType: 'REPAIR', description: 'x' })
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe('VEHICLE_RETIRED'));
    // History stays readable.
    await http()
      .get(maintenance(vehicleId))
      .set(bearer(owner.token))
      .expect(200);
  });
});
