import { Test, type TestingModule } from '@nestjs/testing';
import { AppModule } from '../../src/app.module.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import {
  DrivingSchoolGrade,
  PlanLimitCode,
  TenantRole,
  TenantUserBranchAccess,
} from '../../src/generated/prisma/enums.js';
import type { AuthenticatedTenantUser } from '../../src/tenant/auth/interfaces/authenticated-tenant-user.js';
import { BranchProfileService } from '../../src/tenant/branches/profile/branch-profile.service.js';
import { VehicleLoansService } from '../../src/tenant/vehicles/loans/vehicle-loans.service.js';
import { VehicleRentalsInService } from '../../src/tenant/vehicles/rentals-in/vehicle-rentals-in.service.js';
import { VehicleRentalsOutService } from '../../src/tenant/vehicles/rentals-out/vehicle-rentals-out.service.js';
import { VehiclesService } from '../../src/tenant/vehicles/vehicles.service.js';
import { createTestPrisma, resetDatabase } from '../support/database.js';
import { META } from '../support/fakes.js';
import { createPlatformAdmin } from '../support/platform-fixtures.js';
import {
  createBranch,
  createPlanPrice,
  createPricePlan,
  createSubscription,
  createTenant,
  createTenantUser,
  mainBranchOf,
} from '../support/tenancy-fixtures.js';

const CAR = {
  registrationNumber: 'CAA-3250',
  vehicleClass: 'B',
  make: 'Toyota',
  model: 'Vitz',
  initialOdometerKm: 50_000,
};

const HOUR = 3_600_000;
const inHours = (hours: number) =>
  new Date(Date.now() + hours * HOUR).toISOString();

describe('Vehicle booking persistence (real database)', () => {
  let prisma: PrismaClient;
  let moduleRef: TestingModule;
  let vehicles: VehiclesService;
  let loans: VehicleLoansService;
  let rentals: VehicleRentalsOutService;
  let rentalsIn: VehicleRentalsInService;
  let branchProfiles: BranchProfileService;

  beforeAll(async () => {
    prisma = createTestPrisma();
    moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    await moduleRef.init();
    vehicles = moduleRef.get(VehiclesService);
    loans = moduleRef.get(VehicleLoansService);
    rentals = moduleRef.get(VehicleRentalsOutService);
    rentalsIn = moduleRef.get(VehicleRentalsInService);
    branchProfiles = moduleRef.get(BranchProfileService);
  });

  afterAll(async () => {
    await moduleRef.close();
    await prisma.$disconnect();
  });

  beforeEach(() => resetDatabase(prisma));

  /** A school with licensed Main and Kandy branches and one car at Main. */
  async function school() {
    const admin = await createPlatformAdmin(prisma);
    const tenant = await createTenant(prisma, admin.id);
    const plan = await createPricePlan(prisma, admin.id);
    const price = await createPlanPrice(prisma, plan.id);
    await prisma.planLimit.create({
      data: { planId: plan.id, code: PlanLimitCode.MAX_VEHICLES, value: null },
    });
    await createSubscription(prisma, {
      tenantId: tenant.id,
      planId: plan.id,
      planPriceId: price.id,
      createdById: admin.id,
    });
    const main = await mainBranchOf(prisma, tenant.id);
    const kandy = await createBranch(prisma, {
      tenantId: tenant.id,
      name: 'Kandy',
    });
    const owner = await createTenantUser(prisma, {
      tenantId: tenant.id,
      role: TenantRole.OWNER,
      createdByPlatformAdminId: admin.id,
    });
    const actor: AuthenticatedTenantUser = {
      id: owner.id,
      tenantId: tenant.id,
      email: owner.email,
      fullName: owner.fullName,
      role: TenantRole.OWNER,
      sessionId: crypto.randomUUID(),
      mustChangePassword: false,
      branchAccess: TenantUserBranchAccess.ALL,
      defaultBranchId: main.id,
    };
    for (const id of [main.id, kandy.id]) {
      await branchProfiles.recordLicence(
        actor,
        id,
        {
          licenceNumber: `DS/${id.slice(0, 4)}`,
          grade: DrivingSchoolGrade.C,
          issuedOn: '2026-01-01',
          expiresOn: '2028-01-01',
        },
        META,
      );
    }
    const { vehicle } = await vehicles.create(
      actor,
      { id: main.id, tenantId: tenant.id, name: main.name },
      CAR,
      META,
    );
    return { tenant, main, kandy, owner, actor, vehicle };
  }

  it('serialises concurrent overlapping bookings on the vehicle lock', async () => {
    const { actor, kandy, vehicle } = await school();
    const period = { startsAt: inHours(1), endsAt: inHours(24) };
    const results = await Promise.allSettled([
      loans.book(actor, vehicle.id, { branchId: kandy.id, ...period }, META),
      rentals.book(
        actor,
        vehicle.id,
        {
          renterName: 'Film crew',
          ...period,
          rateType: 'FLAT',
          rateAmount: '5000',
        },
        META,
      ),
      loans.book(actor, vehicle.id, { branchId: kandy.id, ...period }, META),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    for (const r of results.filter((r) => r.status === 'rejected')) {
      expect((r as PromiseRejectedResult).reason.code).toBe(
        'VEHICLE_BOOKING_CONFLICT',
      );
    }
    const open =
      (await prisma.branchVehicleAccess.count()) +
      (await prisma.vehicleRentalOut.count());
    expect(open).toBe(1);
  });

  it('lets two branches lend to each other at the same time without deadlocking', async () => {
    const { tenant, main, kandy, actor } = await school();
    const { vehicle: kandyCar } = await vehicles.create(
      actor,
      { id: kandy.id, tenantId: tenant.id, name: kandy.name },
      { ...CAR, registrationNumber: 'GM-1234' },
      META,
    );
    const mainCar = (await prisma.vehicle.findFirstOrThrow({
      where: { tenantId: tenant.id, homeBranchId: main.id },
    }))!;
    const period = { startsAt: inHours(1), endsAt: inHours(24) };
    for (let round = 0; round < 5; round++) {
      const results = await Promise.allSettled([
        loans.book(actor, mainCar.id, { branchId: kandy.id, ...period }, META),
        loans.book(actor, kandyCar.id, { branchId: main.id, ...period }, META),
      ]);
      for (const r of results) {
        if (r.status === 'rejected') throw r.reason;
      }
      // Hand both over and return them concurrently too (these lock the
      // borrower and audit against the lender).
      const [a, b] = results.map(
        (r) => (r as PromiseFulfilledResult<{ loan: { id: string } }>).value,
      );
      const km = 50_000 + (round + 1) * 100;
      for (const step of ['handOver', 'return'] as const) {
        const outcome = await Promise.allSettled([
          loans[step](
            actor,
            a!.loan.id,
            { odometerKm: km + 50 * (step === 'return' ? 1 : 0) },
            META,
          ),
          loans[step](
            actor,
            b!.loan.id,
            { odometerKm: km + 50 * (step === 'return' ? 1 : 0) },
            META,
          ),
        ]);
        for (const r of outcome) {
          if (r.status === 'rejected') throw r.reason;
        }
      }
    }
  });

  it('records the handover reading, booking state and audit atomically', async () => {
    const { tenant, actor, kandy, vehicle } = await school();
    const { loan } = await loans.book(
      actor,
      vehicle.id,
      { branchId: kandy.id, startsAt: inHours(1), endsAt: inHours(24) },
      META,
    );
    await loans.handOver(actor, loan.id, { odometerKm: 50_400 }, META);
    const stored = await prisma.branchVehicleAccess.findUniqueOrThrow({
      where: { id: loan.id },
    });
    expect(stored).toMatchObject({
      accessType: 'INTERNAL_LOAN',
      status: 'ACTIVE',
      lenderBranchId: vehicle.homeBranchId,
      branchId: kandy.id,
      handoverOdometerKm: 50_400,
      handedOverByTenantUserId: actor.id,
    });
    expect(
      await prisma.vehicleOdometerReading.findFirstOrThrow({
        where: { sourceId: loan.id },
      }),
    ).toMatchObject({
      sourceType: 'INTERNAL_LOAN_HANDOVER',
      readingKm: 50_400,
    });
    expect(
      (await prisma.vehicle.findUniqueOrThrow({ where: { id: vehicle.id } }))
        .currentOdometerKm,
    ).toBe(50_400);
    expect(
      await prisma.tenantAuditLog.count({
        where: {
          tenantId: tenant.id,
          action: 'VEHICLE_LOAN_HANDED_OVER',
          targetId: vehicle.id,
        },
      }),
    ).toBe(1);

    // A failed return (km below the handover) leaves nothing behind.
    await expect(
      loans.return(actor, loan.id, { odometerKm: 50_100 }, META),
    ).rejects.toMatchObject({ code: 'ODOMETER_DECREASE' });
    expect(
      (
        await prisma.branchVehicleAccess.findUniqueOrThrow({
          where: { id: loan.id },
        })
      ).status,
    ).toBe('ACTIVE');
  });

  it('enforces lifecycle, odometer, type and tenant invariants in the database', async () => {
    const a = await school();
    const b = await school();
    const startsAt = new Date(Date.now() + HOUR);
    const endsAt = new Date(Date.now() + 24 * HOUR);
    const loan = {
      tenantId: a.tenant.id,
      vehicleId: a.vehicle.id,
      branchId: a.kandy.id,
      lenderBranchId: a.main.id,
      accessType: 'INTERNAL_LOAN' as const,
      startsAt,
      endsAt,
      createdByTenantUserId: a.owner.id,
    };
    // The valid shape is accepted.
    await prisma.branchVehicleAccess.create({ data: loan });

    const badLoans: Record<string, unknown>[] = [
      { endsAt: startsAt },
      { status: 'ACTIVE' },
      { status: 'ACTIVE', handedOverAt: startsAt },
      { status: 'COMPLETED', handedOverAt: startsAt, handoverOdometerKm: 1 },
      { status: 'CANCELLED' },
      {
        status: 'COMPLETED',
        handedOverAt: startsAt,
        handoverOdometerKm: 500,
        returnedAt: endsAt,
        returnOdometerKm: 400,
      },
      { lenderBranchId: a.kandy.id },
      { lenderBranchId: null },
      { provider: 'XYZ Transport' },
      { rateType: 'FREE', rateAmount: '0' },
      { accessType: 'RENTAL_IN', lenderBranchId: null },
      // Another school's vehicle or branch.
      { vehicleId: b.vehicle.id },
      { branchId: b.kandy.id },
    ];
    for (const extra of badLoans) {
      await expect(
        prisma.branchVehicleAccess.create({ data: { ...loan, ...extra } }),
      ).rejects.toThrow();
    }

    const rental = {
      tenantId: a.tenant.id,
      vehicleId: a.vehicle.id,
      homeBranchId: a.main.id,
      renterName: 'Renter',
      startsAt,
      endsAt,
      rateType: 'PER_DAY' as const,
      rateAmount: '1000',
      createdByTenantUserId: a.owner.id,
    };
    await prisma.vehicleRentalOut.create({ data: rental });
    const badRentals: Record<string, unknown>[] = [
      { rateType: 'FREE' },
      { rateAmount: '-1' },
      { estimatedAmount: '-1' },
      { status: 'ACTIVE', handedOverAt: startsAt },
      {
        status: 'COMPLETED',
        handedOverAt: startsAt,
        handoverOdometerKm: 1,
        returnedAt: endsAt,
        returnOdometerKm: 2,
      },
      { finalAmount: '100' },
      { homeBranchId: b.main.id },
    ];
    for (const extra of badRentals) {
      await expect(
        prisma.vehicleRentalOut.create({ data: { ...rental, ...extra } }),
      ).rejects.toThrow();
    }
  });

  const BUS_RENTAL = {
    vehicle: {
      registrationNumber: 'NB-1234',
      vehicleClass: 'B',
      make: 'Toyota',
      model: 'HiAce',
    },
    provider: 'XYZ Transport',
    rateType: 'PER_DAY' as const,
    rateAmount: '8000',
  };

  it('creates the outside vehicle with the rental atomically, outside the fleet count', async () => {
    const { tenant, actor, kandy } = await school();
    const branch = { id: kandy.id, tenantId: tenant.id, name: kandy.name };
    const { rental } = await rentalsIn.book(
      actor,
      branch,
      { ...BUS_RENTAL, startsAt: inHours(1), endsAt: inHours(24) },
      META,
    );
    const bus = await prisma.vehicle.findUniqueOrThrow({
      where: { id: rental.vehicleId },
    });
    expect(bus).toMatchObject({
      ownershipType: 'EXTERNAL',
      homeBranchId: null,
      registrationNumber: 'NB-1234',
    });
    expect(
      await prisma.vehicle.count({
        where: { tenantId: tenant.id, ownershipType: 'TENANT_OWNED' },
      }),
    ).toBe(1);

    // A booking that fails after creating the vehicle leaves nothing behind.
    await prisma.branchVehicleClass.deleteMany({
      where: { tenantId: tenant.id, branchId: kandy.id },
    });
    await expect(
      rentalsIn.book(
        actor,
        branch,
        {
          ...BUS_RENTAL,
          vehicle: { ...BUS_RENTAL.vehicle, registrationNumber: 'NC-5678' },
          startsAt: inHours(30),
          endsAt: inHours(40),
        },
        META,
      ),
    ).rejects.toMatchObject({ code: 'VEHICLE_CLASS_NOT_OFFERED' });
    expect(
      await prisma.vehicle.count({ where: { registrationNumber: 'NC-5678' } }),
    ).toBe(0);
  });

  it('lets only one of two concurrent first rentals create the same vehicle', async () => {
    const { tenant, actor, main, kandy } = await school();
    const results = await Promise.allSettled(
      [main, kandy].map((b) =>
        rentalsIn.book(
          actor,
          { id: b.id, tenantId: tenant.id, name: b.name },
          { ...BUS_RENTAL, startsAt: inHours(1), endsAt: inHours(24) },
          META,
        ),
      ),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(['CONCURRENT_UPDATE', 'VEHICLE_BOOKING_CONFLICT']).toContain(
      (results.find((r) => r.status === 'rejected') as PromiseRejectedResult)
        .reason.code,
    );
    expect(
      await prisma.vehicle.count({ where: { registrationNumber: 'NB-1234' } }),
    ).toBe(1);
  });

  it('enforces the rental-in rules in the database', async () => {
    const { tenant, actor, kandy, owner } = await school();
    const { rental } = await rentalsIn.book(
      actor,
      { id: kandy.id, tenantId: tenant.id, name: kandy.name },
      { ...BUS_RENTAL, startsAt: inHours(1), endsAt: inHours(24) },
      META,
    );
    const startsAt = new Date(Date.now() + HOUR);
    const endsAt = new Date(Date.now() + 24 * HOUR);
    const row = {
      tenantId: tenant.id,
      vehicleId: rental.vehicleId,
      branchId: kandy.id,
      accessType: 'RENTAL_IN' as const,
      provider: 'XYZ',
      rateType: 'FLAT' as const,
      rateAmount: '100',
      startsAt: new Date(Date.now() + 100 * HOUR),
      endsAt: new Date(Date.now() + 110 * HOUR),
      createdByTenantUserId: owner.id,
    };
    const bad: Record<string, unknown>[] = [
      { rateType: 'FREE' },
      { provider: null },
      { finalAmount: '100' },
      { status: 'ACTIVE', handedOverAt: startsAt },
      {
        status: 'COMPLETED',
        handedOverAt: startsAt,
        handoverOdometerKm: 1,
        returnedAt: endsAt,
        returnOdometerKm: 2,
      },
    ];
    for (const extra of bad) {
      await expect(
        prisma.branchVehicleAccess.create({ data: { ...row, ...extra } }),
      ).rejects.toThrow();
    }
    await prisma.branchVehicleAccess.create({
      data: {
        ...row,
        status: 'COMPLETED',
        handedOverAt: startsAt,
        handoverOdometerKm: 1,
        returnedAt: endsAt,
        returnOdometerKm: 2,
        finalAmount: '100',
      },
    });
  });
});
