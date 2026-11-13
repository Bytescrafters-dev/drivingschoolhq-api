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

const HOUR = 3_600_000;
/** An ISO date-time `hours` from now. */
const inHours = (hours: number) =>
  new Date(Date.now() + hours * HOUR).toISOString();

describe('Vehicle rentals-in (e2e)', () => {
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

  async function addBranch(
    token: string,
    name: string,
    licensed = true,
  ): Promise<string> {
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
    if (licensed) {
      await http()
        .post(`/tenant/branches/${id}/licence`)
        .set(bearer(token))
        .send(GRADE_C_LICENCE)
        .expect(201);
    }
    return id;
  }

  /** Main (Grade C) and Kandy (Grade C) branches; one car at Main, 50,000 km. */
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
      .send(GRADE_C_LICENCE)
      .expect(201);
    const kandyId = await addBranch(owner.token, 'Kandy');
    const vehicleId = (
      await http()
        .post('/tenant/vehicles')
        .set(bearer(owner.token))
        .set('X-Branch-Id', mainBranchId)
        .send(CAR)
        .expect(201)
    ).body.id as string;
    return { owner, mainBranchId, kandyId, vehicleId };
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
        fullName: 'Staff Member',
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

  function bookRentalIn(token: string, branchId: string, body: object) {
    return http()
      .post('/tenant/vehicle-rentals-in')
      .set(bearer(token))
      .set('X-Branch-Id', branchId)
      .send(body);
  }

  const BUS = {
    registrationNumber: 'nb 1234',
    vehicleClass: 'B',
    make: 'Toyota',
    model: 'HiAce',
  };

  function rentalBody(overrides: object = {}) {
    return {
      vehicle: BUS,
      provider: 'XYZ Transport',
      providerContact: '0112223344',
      startsAt: inHours(1),
      endsAt: inHours(49),
      rateType: 'PER_DAY',
      rateAmount: '8000',
      ...overrides,
    };
  }

  function bookLoan(token: string, vehicleId: string, body: object) {
    return http()
      .post(`/tenant/vehicles/${vehicleId}/loans`)
      .set(bearer(token))
      .send(body);
  }

  function vehicleList(token: string, branchId: string, query = '') {
    return http()
      .get(`/tenant/vehicles${query}`)
      .set(bearer(token))
      .set('X-Branch-Id', branchId);
  }

  const code = (expected: string) => (res: request.Response) =>
    expect(res.body.code).toBe(expected);

  it('rents an outside vehicle: booking, handover, use, return', async () => {
    const { owner, mainBranchId, kandyId, vehicleId } = await school('DS1');
    const kandyManager = await staff(
      'DS1',
      owner.token,
      'kandy-bm@school.lk',
      'BRANCH_MANAGER',
      kandyId,
    );
    const kandyDesk = await staff(
      'DS1',
      owner.token,
      'kandy-desk@school.lk',
      'FRONT_DESK',
      kandyId,
    );
    const mainDesk = await staff(
      'DS1',
      owner.token,
      'main-desk@school.lk',
      'FRONT_DESK',
      mainBranchId,
    );
    // The plan is full: renting in needs no fleet seat.
    await prisma.planLimit.updateMany({
      where: { code: 'MAX_VEHICLES' },
      data: { value: 1 },
    });

    await bookRentalIn(kandyDesk.token, kandyId, rentalBody()).expect(403);
    await bookRentalIn(kandyManager.token, kandyId, {
      ...rentalBody(),
      rateAmount: undefined,
    })
      .expect(400)
      .expect(code('RATE_AMOUNT_REQUIRED'));
    const booked = await bookRentalIn(
      kandyManager.token,
      kandyId,
      rentalBody(),
    ).expect(201);
    expect(booked.body).toMatchObject({
      type: 'RENTAL_IN',
      status: 'SCHEDULED',
      branch: { id: kandyId, name: 'Kandy' },
      provider: { name: 'XYZ Transport', contact: '0112223344' },
      vehicle: { registrationNumber: 'NB-1234', vehicleClass: { code: 'B' } },
      rateType: 'PER_DAY',
      estimatedAmount: '16000.00',
      canManage: true,
    });
    const rentalId = booked.body.id as string;
    const busId = booked.body.vehicle.id as string;
    await http()
      .post('/tenant/vehicles')
      .set(bearer(owner.token))
      .set('X-Branch-Id', mainBranchId)
      .send({ ...CAR, registrationNumber: 'GM-1234' })
      .expect(409)
      .expect(code('PLAN_LIMIT_REACHED'));

    // Only the renting branch sees the rental and the vehicle.
    await http()
      .get(`/tenant/vehicle-rentals-in/${rentalId}`)
      .set(bearer(mainDesk.token))
      .expect(404)
      .expect(code('RENTAL_IN_NOT_FOUND'));
    await http()
      .get(`/tenant/vehicles/${busId}`)
      .set(bearer(mainDesk.token))
      .expect(404);
    const before = await http()
      .get(`/tenant/vehicles/${busId}`)
      .set(bearer(kandyDesk.token))
      .expect(200);
    expect(before.body).toMatchObject({
      ownershipType: 'EXTERNAL',
      homeBranch: null,
      viewerAccess: 'RENTER',
      canOperate: true,
      canManage: false,
      readiness: {
        usable: false,
        blockers: [{ code: 'VEHICLE_NOT_ON_RENTAL' }],
        warnings: [],
      },
      nextBooking: { id: rentalId, type: 'RENTAL_IN' },
    });

    // The odometer is required at handover.
    await http()
      .post(`/tenant/vehicle-rentals-in/${rentalId}/handover`)
      .set(bearer(kandyDesk.token))
      .send({})
      .expect(400);
    await http()
      .post(`/tenant/vehicle-rentals-in/${rentalId}/handover`)
      .set(bearer(kandyDesk.token))
      .send({ odometerKm: 212_500 })
      .expect(200)
      .expect(({ body }) => expect(body.status).toBe('ACTIVE'));

    // Kandy holds it now.
    const rentedIn = await vehicleList(
      kandyDesk.token,
      kandyId,
      '?holding=RENTED_IN',
    ).expect(200);
    expect(rentedIn.body).toMatchObject({
      total: 1,
      items: [
        {
          id: busId,
          readiness: { usable: true },
          usage: { id: rentalId, type: 'RENTAL_IN', branch: { id: kandyId } },
        },
      ],
    });
    expect((await vehicleList(kandyDesk.token, kandyId)).body.total).toBe(1);
    expect(
      (await vehicleList(kandyDesk.token, kandyId, '?holding=OWN')).body.total,
    ).toBe(0);

    // The renting branch keeps its details; fleet-only actions are refused.
    await http()
      .patch(`/tenant/vehicles/${busId}`)
      .set(bearer(kandyDesk.token))
      .send({ insuranceProvider: 'Ceylinco', insuranceExpiresOn: '2027-06-30' })
      .expect(200);
    await http()
      .post(`/tenant/vehicles/${busId}/maintenance`)
      .set(bearer(kandyDesk.token))
      .send({ maintenanceType: 'REPAIR', description: 'Tyre' })
      .expect(409)
      .expect(code('VEHICLE_NOT_TENANT_OWNED'));
    await bookLoan(owner.token, busId, {
      branchId: mainBranchId,
      startsAt: inHours(100),
      endsAt: inHours(120),
    })
      .expect(409)
      .expect(code('VEHICLE_NOT_TENANT_OWNED'));
    await http()
      .post(`/tenant/vehicles/${busId}/retire`)
      .set(bearer(owner.token))
      .expect(409)
      .expect(code('VEHICLE_NOT_TENANT_OWNED'));
    await http()
      .post(`/tenant/branches/${kandyId}/close`)
      .set(bearer(owner.token))
      .expect(409)
      .expect(code('BRANCH_HAS_VEHICLE_BOOKINGS'));
    // The school's own car is untouched by all this.
    await http()
      .get(`/tenant/vehicles/${vehicleId}`)
      .set(bearer(mainDesk.token))
      .expect(200);

    const returned = await http()
      .post(`/tenant/vehicle-rentals-in/${rentalId}/return`)
      .set(bearer(kandyDesk.token))
      .send({ odometerKm: 213_080 })
      .expect(200);
    // Returned within the first day: one day at 8,000.
    expect(returned.body).toMatchObject({
      status: 'COMPLETED',
      distanceKm: 580,
      finalAmount: '8000.00',
      computedFinalAmount: '8000.00',
      canOperate: false,
    });

    // History stays visible to Kandy; changes need an open rental.
    const after = await http()
      .get(`/tenant/vehicles/${busId}`)
      .set(bearer(kandyDesk.token))
      .expect(200);
    expect(after.body).toMatchObject({
      canOperate: false,
      currentOdometerKm: 213_080,
      insurance: { provider: 'Ceylinco' },
      readiness: { blockers: [{ code: 'VEHICLE_NOT_ON_RENTAL' }] },
    });
    await http()
      .patch(`/tenant/vehicles/${busId}`)
      .set(bearer(kandyDesk.token))
      .send({ model: 'Coaster' })
      .expect(403)
      .expect(code('RENTAL_IN_NOT_OPEN'));
    const readings = await http()
      .get(`/tenant/vehicles/${busId}/odometer`)
      .set(bearer(kandyDesk.token))
      .expect(200);
    expect(
      readings.body.items.map((r: { sourceType: string }) => r.sourceType),
    ).toEqual(['RENTAL_IN_RETURN', 'RENTAL_IN_HANDOVER']);

    const actions = (
      await prisma.tenantAuditLog.findMany({
        where: { targetId: busId },
        orderBy: { createdAt: 'asc' },
      })
    ).map((a) => a.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'EXTERNAL_VEHICLE_CREATED',
        'VEHICLE_RENTAL_IN_BOOKED',
        'VEHICLE_RENTAL_IN_HANDED_OVER',
        'VEHICLE_UPDATED',
        'VEHICLE_RENTAL_IN_RETURNED',
      ]),
    );
  });

  it('reuses an outside vehicle by registration and keeps one timeline for it', async () => {
    const { owner, mainBranchId, kandyId } = await school('DS1');
    const first = await bookRentalIn(owner.token, kandyId, {
      ...rentalBody(),
      startsAt: inHours(1),
      endsAt: inHours(24),
    }).expect(201);
    const busId = first.body.vehicle.id as string;

    // Another branch can't have the same vehicle at the same time.
    await bookRentalIn(owner.token, mainBranchId, {
      ...rentalBody(),
      startsAt: inHours(12),
      endsAt: inHours(30),
    })
      .expect(409)
      .expect(code('VEHICLE_BOOKING_CONFLICT'));
    // Later is fine: same vehicle, with the provider's latest details.
    const second = await bookRentalIn(owner.token, mainBranchId, {
      ...rentalBody({
        vehicle: { ...BUS, model: 'HiAce Commuter', year: 2020 },
      }),
      startsAt: inHours(48),
      endsAt: inHours(72),
    }).expect(201);
    expect(second.body.vehicle).toMatchObject({
      id: busId,
      model: 'HiAce Commuter',
    });
    expect(
      await prisma.vehicle.count({ where: { ownershipType: 'EXTERNAL' } }),
    ).toBe(1);
    // A later booking that omits optional fields keeps them; the refresh
    // is audited as a vehicle update.
    const third = await bookRentalIn(owner.token, kandyId, {
      ...rentalBody({ vehicle: { ...BUS, model: 'HiAce GL' } }),
      startsAt: inHours(80),
      endsAt: inHours(90),
    }).expect(201);
    expect(third.body.vehicle.id).toBe(busId);
    const refreshed = await prisma.vehicle.findUniqueOrThrow({
      where: { id: busId },
    });
    expect(refreshed).toMatchObject({ model: 'HiAce GL', year: 2020 });
    const updates = await prisma.tenantAuditLog.findMany({
      where: { targetId: busId, action: 'VEHICLE_UPDATED' },
      orderBy: { createdAt: 'asc' },
    });
    expect(updates.map((u) => u.metadata)).toEqual([
      expect.objectContaining({
        reason: 'RENTAL_IN_BOOKING',
        changes: {
          model: { from: 'HiAce', to: 'HiAce Commuter' },
          year: { from: null, to: 2020 },
        },
      }),
      expect.objectContaining({
        changes: { model: { from: 'HiAce Commuter', to: 'HiAce GL' } },
      }),
    ]);
    await http()
      .post(`/tenant/vehicle-rentals-in/${third.body.id}/cancel`)
      .set(bearer(owner.token))
      .send({})
      .expect(200);
    const timeline = await http()
      .get(`/tenant/vehicles/${busId}/bookings`)
      .set(bearer(owner.token))
      .expect(200);
    expect(
      timeline.body.items.map((b: { branch: { id: string } }) => b.branch.id),
    ).toEqual([kandyId, mainBranchId, kandyId]);

    // Registration clashes between the fleet and rented vehicles.
    await bookRentalIn(owner.token, kandyId, {
      ...rentalBody({ vehicle: { ...BUS, vehicleClass: 'A' } }),
      startsAt: inHours(100),
      endsAt: inHours(110),
    })
      .expect(409)
      .expect(code('EXTERNAL_VEHICLE_CLASS_MISMATCH'));
    await bookRentalIn(owner.token, kandyId, {
      ...rentalBody({
        vehicle: { ...BUS, registrationNumber: 'CAA-3250' },
      }),
    })
      .expect(409)
      .expect(code('REGISTRATION_IS_FLEET_VEHICLE'));
    await http()
      .post('/tenant/vehicles')
      .set(bearer(owner.token))
      .set('X-Branch-Id', mainBranchId)
      .send({ ...CAR, registrationNumber: 'NB-1234' })
      .expect(409)
      .expect(code('REGISTRATION_IS_RENTED_VEHICLE'));

    // The renting branch must offer the class.
    const bikesOnly = await addBranch(owner.token, 'Matara');
    await http()
      .put(`/tenant/branches/${bikesOnly}/vehicle-classes`)
      .set(bearer(owner.token))
      .send({ codes: ['A1'] })
      .expect(200);
    await bookRentalIn(owner.token, bikesOnly, {
      ...rentalBody({ vehicle: { ...BUS, registrationNumber: 'NC-5678' } }),
    })
      .expect(409)
      .expect(code('VEHICLE_CLASS_NOT_OFFERED'));

    // Lookup for reuse is school-wide; other schools see nothing.
    const lookup = await http()
      .get('/tenant/vehicles/external?search=nb')
      .set(bearer(owner.token))
      .expect(200);
    expect(lookup.body.items).toMatchObject([
      {
        id: busId,
        registrationNumber: 'NB-1234',
        vehicleClass: { code: 'B' },
        model: 'HiAce GL',
      },
    ]);
    const other = await school('DS2');
    expect(
      (
        await http()
          .get('/tenant/vehicles/external')
          .set(bearer(other.owner.token))
          .expect(200)
      ).body.items,
    ).toEqual([]);
    await http()
      .get(`/tenant/vehicle-rentals-in/${first.body.id}`)
      .set(bearer(other.owner.token))
      .expect(404);
    await http()
      .get(`/tenant/vehicles/${busId}`)
      .set(bearer(other.owner.token))
      .expect(404);

    // Edits re-price and re-check the timeline; cancelling frees it.
    await http()
      .patch(`/tenant/vehicle-rentals-in/${second.body.id}`)
      .set(bearer(owner.token))
      .send({ rateType: 'FLAT', rateAmount: '20000', provider: 'ABC Hire' })
      .expect(200)
      .expect(({ body }) =>
        expect(body).toMatchObject({
          estimatedAmount: '20000.00',
          provider: { name: 'ABC Hire' },
        }),
      );
    await http()
      .patch(`/tenant/vehicle-rentals-in/${second.body.id}`)
      .set(bearer(owner.token))
      .send({ startsAt: inHours(20) })
      .expect(409)
      .expect(code('VEHICLE_BOOKING_CONFLICT'));
    await http()
      .post(`/tenant/vehicle-rentals-in/${first.body.id}/cancel`)
      .set(bearer(owner.token))
      .send({ reason: 'Not needed' })
      .expect(200)
      .expect(({ body }) => expect(body.status).toBe('CANCELLED'));
    const kandyRentals = await http()
      .get('/tenant/vehicle-rentals-in?status=CANCELLED')
      .set(bearer(owner.token))
      .set('X-Branch-Id', kandyId)
      .expect(200);
    // The first rental and the refresh check's third rental.
    expect(kandyRentals.body.total).toBe(2);
  });

  it('a rental cancelled before handover gives no lasting access to the vehicle', async () => {
    const { owner, kandyId } = await school('DS1');
    const kandyDesk = await staff(
      'DS1',
      owner.token,
      'kandy-desk@school.lk',
      'FRONT_DESK',
      kandyId,
    );
    const booked = await bookRentalIn(
      owner.token,
      kandyId,
      rentalBody(),
    ).expect(201);
    const busId = booked.body.vehicle.id as string;
    await http()
      .get(`/tenant/vehicles/${busId}`)
      .set(bearer(kandyDesk.token))
      .expect(200);
    await http()
      .post(`/tenant/vehicle-rentals-in/${booked.body.id}/cancel`)
      .set(bearer(owner.token))
      .send({})
      .expect(200);
    await http()
      .get(`/tenant/vehicles/${busId}`)
      .set(bearer(kandyDesk.token))
      .expect(404);
    // The rental record itself stays visible to the branch.
    await http()
      .get(`/tenant/vehicle-rentals-in/${booked.body.id}`)
      .set(bearer(kandyDesk.token))
      .expect(200);
  });
});
