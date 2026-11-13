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

describe('Vehicle loans and rentals-out (e2e)', () => {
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

  function bookLoan(token: string, vehicleId: string, body: object) {
    return http()
      .post(`/tenant/vehicles/${vehicleId}/loans`)
      .set(bearer(token))
      .send(body);
  }

  function bookRental(token: string, vehicleId: string, body: object) {
    return http()
      .post(`/tenant/vehicles/${vehicleId}/rentals-out`)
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

  describe('internal loans', () => {
    it('lends a vehicle to another branch: booking, handover, use, return', async () => {
      const { owner, mainBranchId, kandyId, vehicleId } = await school('DS1');
      const mainDesk = await staff(
        'DS1',
        owner.token,
        'main-desk@school.lk',
        'FRONT_DESK',
        mainBranchId,
      );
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
      const period = { startsAt: inHours(1), endsAt: inHours(48) };

      // Only the lending side with VEHICLES_MANAGE books.
      await bookLoan(mainDesk.token, vehicleId, {
        branchId: kandyId,
        ...period,
      }).expect(403);
      await bookLoan(kandyManager.token, vehicleId, {
        branchId: kandyId,
        ...period,
      })
        .expect(404)
        .expect(code('VEHICLE_NOT_FOUND'));
      await bookLoan(owner.token, vehicleId, {
        branchId: mainBranchId,
        ...period,
      })
        .expect(400)
        .expect(code('LOAN_TO_HOME_BRANCH'));

      const booked = await bookLoan(owner.token, vehicleId, {
        branchId: kandyId,
        ...period,
        notes: 'Exam week',
      }).expect(201);
      expect(booked.body).toMatchObject({
        type: 'INTERNAL_LOAN',
        status: 'SCHEDULED',
        lenderBranch: { id: mainBranchId },
        borrowerBranch: { id: kandyId, name: 'Kandy' },
        vehicle: { id: vehicleId, vehicleClass: { code: 'B' } },
        notes: 'Exam week',
        canManage: true,
        canOperate: true,
        overdue: false,
      });
      const loanId = booked.body.id as string;

      // One timeline per vehicle: overlapping loans and rentals clash.
      await bookLoan(owner.token, vehicleId, {
        branchId: kandyId,
        startsAt: inHours(24),
        endsAt: inHours(72),
      })
        .expect(409)
        .expect(code('VEHICLE_BOOKING_CONFLICT'));
      await bookRental(owner.token, vehicleId, {
        renterName: 'Film crew',
        startsAt: inHours(2),
        endsAt: inHours(5),
        rateType: 'FLAT',
        rateAmount: '5000',
      })
        .expect(409)
        .expect(code('VEHICLE_BOOKING_CONFLICT'));

      // The borrower sees the vehicle and the loan, but can't change either.
      const seen = await http()
        .get(`/tenant/vehicles/${vehicleId}`)
        .set(bearer(kandyManager.token))
        .expect(200);
      expect(seen.body).toMatchObject({
        viewerAccess: 'BORROWER',
        canOperate: false,
        canManage: false,
        usage: null,
        nextBooking: { id: loanId, type: 'INTERNAL_LOAN', status: 'SCHEDULED' },
      });
      const incoming = await http()
        .get('/tenant/vehicle-loans?direction=IN')
        .set(bearer(kandyManager.token))
        .set('X-Branch-Id', kandyId)
        .expect(200);
      expect(incoming.body).toMatchObject({
        total: 1,
        items: [{ id: loanId, canManage: false, canOperate: true }],
      });
      await http()
        .patch(`/tenant/vehicle-loans/${loanId}`)
        .set(bearer(kandyManager.token))
        .send({ endsAt: inHours(60) })
        .expect(403)
        .expect(code('VEHICLE_HOME_BRANCH_ONLY'));
      await http()
        .post(`/tenant/vehicles/${vehicleId}/odometer`)
        .set(bearer(kandyDesk.token))
        .send({ readingKm: 50_010 })
        .expect(403)
        .expect(code('VEHICLE_HOME_BRANCH_ONLY'));

      // Handover by the borrower's front desk, with the odometer.
      await http()
        .post(`/tenant/vehicle-loans/${loanId}/handover`)
        .set(bearer(kandyDesk.token))
        .send({ odometerKm: 49_000 })
        .expect(409)
        .expect(code('ODOMETER_DECREASE'));
      const handedOver = await http()
        .post(`/tenant/vehicle-loans/${loanId}/handover`)
        .set(bearer(kandyDesk.token))
        .send({ odometerKm: 50_500 })
        .expect(200);
      expect(handedOver.body).toMatchObject({
        status: 'ACTIVE',
        handoverOdometerKm: 50_500,
        handedOverBy: { id: kandyDesk.id },
      });

      // Kandy holds the vehicle now; Main sees it as on loan.
      const kandyFleet = await vehicleList(
        kandyDesk.token,
        kandyId,
        '?holding=BORROWED',
      ).expect(200);
      expect(kandyFleet.body).toMatchObject({
        total: 1,
        items: [
          {
            id: vehicleId,
            viewerAccess: 'BORROWER',
            canOperate: true,
            canManage: false,
            readiness: { usable: true },
            usage: { id: loanId, branch: { id: kandyId } },
          },
        ],
        classes: [{ code: 'B', count: 1 }],
      });
      expect(
        (await vehicleList(kandyDesk.token, kandyId, '?holding=OWN')).body
          .total,
      ).toBe(0);
      const mainFleet = await vehicleList(owner.token, mainBranchId).expect(
        200,
      );
      expect(mainFleet.body.items[0]).toMatchObject({
        id: vehicleId,
        viewerAccess: 'HOME',
        readiness: {
          usable: false,
          blockers: [{ code: 'VEHICLE_ON_LOAN' }],
        },
        usage: { type: 'INTERNAL_LOAN', status: 'ACTIVE' },
      });

      // The borrower records readings and status; details stay with home.
      await http()
        .post(`/tenant/vehicles/${vehicleId}/odometer`)
        .set(bearer(kandyDesk.token))
        .send({ readingKm: 50_550 })
        .expect(201);
      await http()
        .patch(`/tenant/vehicles/${vehicleId}`)
        .set(bearer(kandyDesk.token))
        .send({ make: 'Honda' })
        .expect(403)
        .expect(code('VEHICLE_HOME_BRANCH_ONLY'));

      // Nothing that would strand the loan.
      await http()
        .post(`/tenant/vehicles/${vehicleId}/retire`)
        .set(bearer(owner.token))
        .expect(409)
        .expect(code('VEHICLE_HAS_OPEN_BOOKINGS'));
      await http()
        .post(`/tenant/branches/${kandyId}/close`)
        .set(bearer(owner.token))
        .expect(409)
        .expect(code('BRANCH_HAS_VEHICLE_BOOKINGS'));
      await http()
        .post(`/tenant/vehicle-loans/${loanId}/cancel`)
        .set(bearer(owner.token))
        .send({})
        .expect(409)
        .expect(code('BOOKING_ALREADY_HANDED_OVER'));

      // Return: below the handover/current km is rejected.
      await http()
        .post(`/tenant/vehicle-loans/${loanId}/return`)
        .set(bearer(kandyDesk.token))
        .send({ odometerKm: 50_540 })
        .expect(409)
        .expect(code('ODOMETER_DECREASE'));
      const returned = await http()
        .post(`/tenant/vehicle-loans/${loanId}/return`)
        .set(bearer(kandyDesk.token))
        .send({ odometerKm: 50_581 })
        .expect(200);
      expect(returned.body).toMatchObject({
        status: 'COMPLETED',
        returnOdometerKm: 50_581,
        distanceKm: 81,
        canManage: false,
        canOperate: false,
      });

      // Back home: the borrower loses sight of the vehicle, history remains.
      await http()
        .get(`/tenant/vehicles/${vehicleId}`)
        .set(bearer(kandyManager.token))
        .expect(404);
      await http()
        .get(`/tenant/vehicle-loans/${loanId}`)
        .set(bearer(kandyManager.token))
        .expect(200);
      const home = await http()
        .get(`/tenant/vehicles/${vehicleId}`)
        .set(bearer(owner.token))
        .expect(200);
      expect(home.body).toMatchObject({
        usage: null,
        currentOdometerKm: 50_581,
        readiness: { usable: true },
      });
      const readings = await http()
        .get(`/tenant/vehicles/${vehicleId}/odometer`)
        .set(bearer(owner.token))
        .expect(200);
      expect(
        readings.body.items
          .slice(0, 3)
          .map((r: { sourceType: string }) => r.sourceType),
      ).toEqual(['INTERNAL_LOAN_RETURN', 'MANUAL', 'INTERNAL_LOAN_HANDOVER']);
      expect(readings.body.items[0].sourceId).toBe(loanId);
      const bookings = await http()
        .get(`/tenant/vehicles/${vehicleId}/bookings`)
        .set(bearer(owner.token))
        .expect(200);
      expect(bookings.body).toMatchObject({
        total: 1,
        items: [{ id: loanId, type: 'INTERNAL_LOAN', status: 'COMPLETED' }],
      });

      const audit = await prisma.tenantAuditLog.findMany({
        where: { action: { startsWith: 'VEHICLE_LOAN_' } },
        orderBy: { createdAt: 'asc' },
      });
      expect(audit.map((a) => a.action)).toEqual([
        'VEHICLE_LOAN_BOOKED',
        'VEHICLE_LOAN_HANDED_OVER',
        'VEHICLE_LOAN_RETURNED',
      ]);
      expect(audit[2]!.metadata).toMatchObject({ loanId, distanceKm: 81 });
    });

    it('lists the branches a vehicle can be lent to, school-wide', async () => {
      const { owner, mainBranchId, kandyId, vehicleId } = await school('DS1');
      const unlicensed = await addBranch(owner.token, 'Galle', false);
      const bikesOnly = await addBranch(owner.token, 'Matara');
      await http()
        .put(`/tenant/branches/${bikesOnly}/vehicle-classes`)
        .set(bearer(owner.token))
        .send({ codes: ['A1'] })
        .expect(200);
      const closed = await addBranch(owner.token, 'Jaffna');
      await http()
        .post(`/tenant/branches/${closed}/close`)
        .set(bearer(owner.token))
        .expect(200);
      await school('DS2');
      // A branch manager who only works in Main still sees every branch.
      const mainManager = await staff(
        'DS1',
        owner.token,
        'main-bm@school.lk',
        'BRANCH_MANAGER',
        mainBranchId,
      );
      const targets = await http()
        .get(`/tenant/vehicles/${vehicleId}/loan-targets`)
        .set(bearer(mainManager.token))
        .expect(200);
      expect(targets.body.items).toEqual([
        { id: kandyId, name: 'Kandy', canBorrow: true, blocker: null },
        {
          id: unlicensed,
          name: 'Galle',
          canBorrow: false,
          blocker: 'BRANCH_PROFILE_INCOMPLETE',
        },
        {
          id: bikesOnly,
          name: 'Matara',
          canBorrow: false,
          blocker: 'VEHICLE_CLASS_NOT_OFFERED',
        },
      ]);
      await bookLoan(mainManager.token, vehicleId, {
        branchId: kandyId,
        startsAt: inHours(1),
        endsAt: inHours(24),
      }).expect(201);

      // Same access as booking a loan.
      const mainDesk = await staff(
        'DS1',
        owner.token,
        'main-desk@school.lk',
        'FRONT_DESK',
        mainBranchId,
      );
      await http()
        .get(`/tenant/vehicles/${vehicleId}/loan-targets`)
        .set(bearer(mainDesk.token))
        .expect(403);
      const kandyManager = await staff(
        'DS1',
        owner.token,
        'kandy-bm@school.lk',
        'BRANCH_MANAGER',
        kandyId,
      );
      // Kandy sees the vehicle through the scheduled loan, but doesn't lend it.
      await http()
        .get(`/tenant/vehicles/${vehicleId}/loan-targets`)
        .set(bearer(kandyManager.token))
        .expect(403)
        .expect(code('VEHICLE_HOME_BRANCH_ONLY'));
      const bus = await http()
        .post('/tenant/vehicle-rentals-in')
        .set(bearer(owner.token))
        .set('X-Branch-Id', kandyId)
        .send({
          vehicle: {
            registrationNumber: 'NB-1234',
            vehicleClass: 'B',
            make: 'Toyota',
            model: 'HiAce',
          },
          provider: 'XYZ Transport',
          startsAt: inHours(30),
          endsAt: inHours(40),
          rateType: 'FLAT',
          rateAmount: '5000',
        })
        .expect(201);
      await http()
        .get(`/tenant/vehicles/${bus.body.vehicle.id}/loan-targets`)
        .set(bearer(owner.token))
        .expect(409)
        .expect(code('VEHICLE_NOT_TENANT_OWNED'));
    });

    it('shows borrowers that a vehicle is rented out, but not to whom', async () => {
      const { owner, kandyId, vehicleId } = await school('DS1');
      const kandyManager = await staff(
        'DS1',
        owner.token,
        'kandy-bm@school.lk',
        'BRANCH_MANAGER',
        kandyId,
      );
      await bookLoan(owner.token, vehicleId, {
        branchId: kandyId,
        startsAt: inHours(1),
        endsAt: inHours(24),
      }).expect(201);
      await bookRental(owner.token, vehicleId, {
        renterName: 'Lanka Films',
        startsAt: inHours(48),
        endsAt: inHours(72),
        rateType: 'FLAT',
        rateAmount: '5000',
      }).expect(201);
      const renterOf = (body: {
        items: { type: string; renterName: string | null }[];
      }) => body.items.find((b) => b.type === 'RENTAL_OUT')!.renterName;
      const home = await http()
        .get(`/tenant/vehicles/${vehicleId}/bookings`)
        .set(bearer(owner.token))
        .expect(200);
      expect(renterOf(home.body)).toBe('Lanka Films');
      const borrower = await http()
        .get(`/tenant/vehicles/${vehicleId}/bookings`)
        .set(bearer(kandyManager.token))
        .expect(200);
      expect(borrower.body.total).toBe(2);
      expect(renterOf(borrower.body)).toBeNull();
    });

    it('lends only to active branches of the school that offer the class', async () => {
      const { owner, vehicleId } = await school('DS1');
      const period = { startsAt: inHours(1), endsAt: inHours(24) };
      const unlicensed = await addBranch(owner.token, 'Galle', false);
      await bookLoan(owner.token, vehicleId, {
        branchId: unlicensed,
        ...period,
      })
        .expect(409)
        .expect(code('BRANCH_PROFILE_INCOMPLETE'));

      const bikesOnly = await addBranch(owner.token, 'Matara');
      await http()
        .put(`/tenant/branches/${bikesOnly}/vehicle-classes`)
        .set(bearer(owner.token))
        .send({ codes: ['A1'] })
        .expect(200);
      await bookLoan(owner.token, vehicleId, { branchId: bikesOnly, ...period })
        .expect(409)
        .expect(code('VEHICLE_CLASS_NOT_OFFERED'));

      const closing = await addBranch(owner.token, 'Jaffna');
      await http()
        .post(`/tenant/branches/${closing}/close`)
        .set(bearer(owner.token))
        .expect(200);
      await bookLoan(owner.token, vehicleId, { branchId: closing, ...period })
        .expect(409)
        .expect(code('BRANCH_CLOSED'));

      const other = await school('DS2');
      await bookLoan(owner.token, vehicleId, {
        branchId: other.kandyId,
        ...period,
      })
        .expect(404)
        .expect(code('BRANCH_NOT_FOUND'));

      await bookLoan(owner.token, vehicleId, {
        branchId: unlicensed,
        startsAt: inHours(5),
        endsAt: inHours(2),
      })
        .expect(400)
        .expect(code('INVALID_BOOKING_PERIOD'));
      await bookLoan(owner.token, vehicleId, {
        branchId: unlicensed,
        startsAt: inHours(-5),
        endsAt: inHours(-2),
      })
        .expect(400)
        .expect(code('BOOKING_IN_PAST'));
    });

    it('edits and cancels scheduled loans; closed loans are history', async () => {
      const { owner, mainBranchId, kandyId, vehicleId } = await school('DS1');
      const first = (
        await bookLoan(owner.token, vehicleId, {
          branchId: kandyId,
          startsAt: inHours(1),
          endsAt: inHours(24),
        }).expect(201)
      ).body.id as string;
      const second = (
        await bookLoan(owner.token, vehicleId, {
          branchId: kandyId,
          startsAt: inHours(48),
          endsAt: inHours(72),
        }).expect(201)
      ).body.id as string;

      // Extending into the next loan clashes; a shorter extension is fine.
      await http()
        .patch(`/tenant/vehicle-loans/${first}`)
        .set(bearer(owner.token))
        .send({ endsAt: inHours(50) })
        .expect(409)
        .expect(code('VEHICLE_BOOKING_CONFLICT'));
      const extended = inHours(30);
      await http()
        .patch(`/tenant/vehicle-loans/${first}`)
        .set(bearer(owner.token))
        .send({ endsAt: extended, notes: 'Two more days' })
        .expect(200)
        .expect(({ body }) =>
          expect(body).toMatchObject({
            endsAt: extended,
            notes: 'Two more days',
          }),
        );

      // A vehicle that isn't Active can't be handed over.
      await http()
        .post(`/tenant/vehicles/${vehicleId}/status`)
        .set(bearer(owner.token))
        .send({ status: 'MAINTENANCE' })
        .expect(200);
      await http()
        .post(`/tenant/vehicle-loans/${first}/handover`)
        .set(bearer(owner.token))
        .send({ odometerKm: 50_000 })
        .expect(409)
        .expect(code('VEHICLE_NOT_USABLE'));

      // Retiring waits for open bookings; cancelling frees the timeline.
      await http()
        .post(`/tenant/vehicle-loans/${first}/cancel`)
        .set(bearer(owner.token))
        .send({ reason: 'Car in the garage' })
        .expect(200)
        .expect(({ body }) =>
          expect(body).toMatchObject({
            status: 'CANCELLED',
            cancelReason: 'Car in the garage',
          }),
        );
      await http()
        .patch(`/tenant/vehicle-loans/${first}`)
        .set(bearer(owner.token))
        .send({ notes: 'too late' })
        .expect(409)
        .expect(code('BOOKING_CLOSED'));
      await http()
        .post(`/tenant/vehicle-loans/${second}/return`)
        .set(bearer(owner.token))
        .send({ odometerKm: 50_000 })
        .expect(409)
        .expect(code('BOOKING_NOT_HANDED_OVER'));
      await http()
        .post(`/tenant/vehicles/${vehicleId}/transfer`)
        .set(bearer(owner.token))
        .send({ branchId: kandyId })
        .expect(409)
        .expect(code('VEHICLE_HAS_OPEN_BOOKINGS'));
      await http()
        .post(`/tenant/vehicle-loans/${second}/cancel`)
        .set(bearer(owner.token))
        .send({})
        .expect(200);
      await http()
        .post(`/tenant/vehicles/${vehicleId}/retire`)
        .set(bearer(owner.token))
        .expect(200);

      const outgoing = await http()
        .get('/tenant/vehicle-loans?direction=OUT&status=CANCELLED')
        .set(bearer(owner.token))
        .set('X-Branch-Id', mainBranchId)
        .expect(200);
      expect(outgoing.body.total).toBe(2);

      // Another school can't see or touch them.
      const other = await school('DS2');
      await http()
        .get(`/tenant/vehicle-loans/${first}`)
        .set(bearer(other.owner.token))
        .expect(404)
        .expect(code('LOAN_NOT_FOUND'));
      await http()
        .post(`/tenant/vehicle-loans/${second}/handover`)
        .set(bearer(other.owner.token))
        .send({ odometerKm: 60_000 })
        .expect(404);
      await bookLoan(other.owner.token, vehicleId, {
        branchId: other.kandyId,
        startsAt: inHours(1),
        endsAt: inHours(2),
      })
        .expect(404)
        .expect(code('VEHICLE_NOT_FOUND'));
    });
  });

  describe('rentals-out', () => {
    it('rents a vehicle out with an estimate, handover, return and final amount', async () => {
      const { owner, mainBranchId, kandyId, vehicleId } = await school('DS1');
      const mainDesk = await staff(
        'DS1',
        owner.token,
        'main-desk@school.lk',
        'FRONT_DESK',
        mainBranchId,
      );
      const kandyManager = await staff(
        'DS1',
        owner.token,
        'kandy-bm@school.lk',
        'BRANCH_MANAGER',
        kandyId,
      );
      const rental = {
        renterName: 'Lanka Films',
        renterPhone: '0771112222',
        renterReference: 'PV 12345',
        startsAt: inHours(1),
        endsAt: inHours(1 + 72),
        rateType: 'PER_DAY',
        rateAmount: '12000',
      };
      await bookRental(mainDesk.token, vehicleId, rental).expect(403);
      await bookRental(kandyManager.token, vehicleId, rental).expect(404);
      await bookRental(owner.token, vehicleId, {
        ...rental,
        rateAmount: undefined,
      })
        .expect(400)
        .expect(code('RATE_AMOUNT_REQUIRED'));
      await bookRental(owner.token, vehicleId, {
        ...rental,
        rateType: 'FREE',
      })
        .expect(400)
        .expect(code('INVALID_RATE'));

      const booked = await bookRental(owner.token, vehicleId, rental).expect(
        201,
      );
      expect(booked.body).toMatchObject({
        type: 'RENTAL_OUT',
        status: 'SCHEDULED',
        homeBranch: { id: mainBranchId },
        renter: {
          name: 'Lanka Films',
          phone: '0771112222',
          reference: 'PV 12345',
        },
        rateType: 'PER_DAY',
        rateAmount: '12000.00',
        estimatedAmount: '36000.00',
        finalAmount: null,
      });
      const rentalId = booked.body.id as string;

      // Other branches don't see the rental.
      await http()
        .get(`/tenant/vehicle-rentals-out/${rentalId}`)
        .set(bearer(kandyManager.token))
        .expect(404)
        .expect(code('RENTAL_OUT_NOT_FOUND'));

      // Re-pricing follows the planned period.
      await http()
        .patch(`/tenant/vehicle-rentals-out/${rentalId}`)
        .set(bearer(owner.token))
        .send({
          endsAt: new Date(
            Date.parse(rental.startsAt) + 96 * HOUR,
          ).toISOString(),
        })
        .expect(200)
        .expect(({ body }) => expect(body.estimatedAmount).toBe('48000.00'));
      await http()
        .patch(`/tenant/vehicle-rentals-out/${rentalId}`)
        .set(bearer(owner.token))
        .send({ rateType: 'FLAT', rateAmount: '40000' })
        .expect(200)
        .expect(({ body }) =>
          expect(body).toMatchObject({
            rateType: 'FLAT',
            estimatedAmount: '40000.00',
          }),
        );
      await http()
        .patch(`/tenant/vehicle-rentals-out/${rentalId}`)
        .set(bearer(owner.token))
        .send({ rateType: 'PER_KM', rateAmount: '45.50' })
        .expect(200)
        .expect(({ body }) => expect(body.estimatedAmount).toBeNull());

      // Front desk hands it over; nobody in the school can use it meanwhile.
      await http()
        .post(`/tenant/vehicle-rentals-out/${rentalId}/handover`)
        .set(bearer(mainDesk.token))
        .send({ odometerKm: 54_500 })
        .expect(200)
        .expect(({ body }) => expect(body.status).toBe('ACTIVE'));
      const out = await http()
        .get(`/tenant/vehicles/${vehicleId}`)
        .set(bearer(mainDesk.token))
        .expect(200);
      expect(out.body).toMatchObject({
        usage: { id: rentalId, type: 'RENTAL_OUT', renterName: 'Lanka Films' },
        readiness: {
          usable: false,
          blockers: [{ code: 'VEHICLE_RENTED_OUT' }],
        },
      });
      await bookLoan(owner.token, vehicleId, {
        branchId: kandyId,
        startsAt: inHours(2),
        endsAt: inHours(3),
      })
        .expect(409)
        .expect(code('VEHICLE_BOOKING_CONFLICT'));

      // Return: 620 km at 45.50/km.
      const returned = await http()
        .post(`/tenant/vehicle-rentals-out/${rentalId}/return`)
        .set(bearer(mainDesk.token))
        .send({ odometerKm: 55_120 })
        .expect(200);
      expect(returned.body).toMatchObject({
        status: 'COMPLETED',
        distanceKm: 620,
        finalAmount: '28210.00',
        computedFinalAmount: '28210.00',
      });
      const readings = await http()
        .get(`/tenant/vehicles/${vehicleId}/odometer`)
        .set(bearer(owner.token))
        .expect(200);
      expect(
        readings.body.items
          .slice(0, 2)
          .map((r: { sourceType: string }) => r.sourceType),
      ).toEqual(['RENTAL_OUT_RETURN', 'RENTAL_OUT_HANDOVER']);

      const list = await http()
        .get('/tenant/vehicle-rentals-out?status=COMPLETED')
        .set(bearer(mainDesk.token))
        .set('X-Branch-Id', mainBranchId)
        .expect(200);
      expect(list.body).toMatchObject({ total: 1, items: [{ id: rentalId }] });
    });

    it('lets staff override the final amount (audited) and cancels scheduled rentals', async () => {
      const { owner, vehicleId } = await school('DS1');
      const rentalId = (
        await bookRental(owner.token, vehicleId, {
          renterName: 'Wedding party',
          startsAt: inHours(1),
          endsAt: inHours(10),
          rateType: 'PER_HOUR',
          rateAmount: '1500',
        }).expect(201)
      ).body.id as string;
      await http()
        .post(`/tenant/vehicle-rentals-out/${rentalId}/handover`)
        .set(bearer(owner.token))
        .send({ odometerKm: 50_000 })
        .expect(200);
      const returned = await http()
        .post(`/tenant/vehicle-rentals-out/${rentalId}/return`)
        .set(bearer(owner.token))
        .send({ odometerKm: 50_040, finalAmount: '10000' })
        .expect(200);
      // Returned within the first hour: the rate gives one hour.
      expect(returned.body).toMatchObject({
        finalAmount: '10000.00',
        computedFinalAmount: '1500.00',
      });
      const audit = await prisma.tenantAuditLog.findFirstOrThrow({
        where: { action: 'VEHICLE_RENTAL_OUT_RETURNED' },
      });
      expect(audit.metadata).toMatchObject({
        computedAmount: '1500.00',
        finalAmount: '10000.00',
        overridden: true,
      });

      const free = (
        await bookRental(owner.token, vehicleId, {
          renterName: 'Charity drive',
          startsAt: inHours(24),
          endsAt: inHours(30),
          rateType: 'FREE',
        }).expect(201)
      ).body;
      expect(free).toMatchObject({
        rateAmount: '0.00',
        estimatedAmount: '0.00',
      });
      await http()
        .post(`/tenant/vehicle-rentals-out/${free.id}/cancel`)
        .set(bearer(owner.token))
        .send({ reason: 'Postponed' })
        .expect(200)
        .expect(({ body }) => expect(body.status).toBe('CANCELLED'));
      const timeline = await http()
        .get(`/tenant/vehicles/${vehicleId}/bookings`)
        .set(bearer(owner.token))
        .expect(200);
      expect(
        timeline.body.items.map((b: { status: string }) => b.status),
      ).toEqual(['CANCELLED', 'COMPLETED']);
    });
  });
});
