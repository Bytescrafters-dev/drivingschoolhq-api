import { Test, type TestingModule } from '@nestjs/testing';
import { AppModule } from '../../src/app.module.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import {
  DrivingSchoolGrade,
  PlanLimitCode,
  TenantRole,
  TenantUserBranchAccess,
  VehicleOwnershipType,
  VehicleStatus,
} from '../../src/generated/prisma/enums.js';
import type { AuthenticatedTenantUser } from '../../src/tenant/auth/interfaces/authenticated-tenant-user.js';
import { BranchProfileService } from '../../src/tenant/branches/profile/branch-profile.service.js';
import { VehicleMaintenanceService } from '../../src/tenant/vehicles/maintenance/vehicle-maintenance.service.js';
import { VehiclesService } from '../../src/tenant/vehicles/vehicles.service.js';
import { createTestPrisma, resetDatabase } from '../support/database.js';
import { META } from '../support/fakes.js';
import { createPlatformAdmin } from '../support/platform-fixtures.js';
import {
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
};

describe('Vehicle persistence (real database)', () => {
  let prisma: PrismaClient;
  let moduleRef: TestingModule;
  let service: VehiclesService;
  let branchProfiles: BranchProfileService;
  let maintenance: VehicleMaintenanceService;

  beforeAll(async () => {
    prisma = createTestPrisma();
    moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    await moduleRef.init();
    service = moduleRef.get(VehiclesService);
    branchProfiles = moduleRef.get(BranchProfileService);
    maintenance = moduleRef.get(VehicleMaintenanceService);
  });

  afterAll(async () => {
    await moduleRef.close();
    await prisma.$disconnect();
  });

  beforeEach(() => resetDatabase(prisma));

  async function school(maxVehicles: number | null = null) {
    const admin = await createPlatformAdmin(prisma);
    const tenant = await createTenant(prisma, admin.id);
    const plan = await createPricePlan(prisma, admin.id);
    const price = await createPlanPrice(prisma, plan.id);
    await prisma.planLimit.create({
      data: {
        planId: plan.id,
        code: PlanLimitCode.MAX_VEHICLES,
        value: maxVehicles,
      },
    });
    await createSubscription(prisma, {
      tenantId: tenant.id,
      planId: plan.id,
      planPriceId: price.id,
      createdById: admin.id,
    });
    const main = await mainBranchOf(prisma, tenant.id);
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
    await branchProfiles.recordLicence(
      actor,
      main.id,
      {
        licenceNumber: 'DS/1',
        grade: DrivingSchoolGrade.A,
        issuedOn: '2026-01-01',
        expiresOn: '2028-01-01',
      },
      META,
    );
    const branch = { id: main.id, tenantId: tenant.id, name: main.name };
    return { tenant, main, owner, actor, branch };
  }

  it('stores the vehicle, its initial reading and the audit in one go', async () => {
    const { tenant, actor, branch } = await school();
    const view = await service.create(
      actor,
      branch,
      { ...CAR, registrationNumber: 'caa3250', initialOdometerKm: 1200 },
      META,
    );
    const stored = await prisma.vehicle.findUniqueOrThrow({
      where: { id: view.vehicle.id },
      include: { odometerReadings: true },
    });
    expect(stored).toMatchObject({
      registrationNumber: 'CAA-3250',
      ownershipType: 'TENANT_OWNED',
      homeBranchId: branch.id,
      currentOdometerKm: 1200,
    });
    expect(stored.odometerReadings).toMatchObject([
      {
        readingKm: 1200,
        sourceType: 'INITIAL',
        recordedByTenantUserId: actor.id,
      },
    ]);
    expect(
      await prisma.tenantAuditLog.count({
        where: {
          tenantId: tenant.id,
          action: 'VEHICLE_CREATED',
          targetId: stored.id,
          branchId: branch.id,
        },
      }),
    ).toBe(1);
  });

  it('never lets concurrent registrations exceed MAX_VEHICLES', async () => {
    const { tenant, actor, branch } = await school(1);
    const results = await Promise.allSettled([
      service.create(actor, branch, CAR, META),
      service.create(
        actor,
        branch,
        { ...CAR, registrationNumber: 'GM-1234' },
        META,
      ),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected');
    expect((rejected as PromiseRejectedResult).reason.code).toBe(
      'PLAN_LIMIT_REACHED',
    );
    expect(await prisma.vehicle.count({ where: { tenantId: tenant.id } })).toBe(
      1,
    );
  });

  it('keeps registrations unique per school only', async () => {
    const a = await school();
    const b = await school();
    await service.create(a.actor, a.branch, CAR, META);
    await expect(
      service.create(b.actor, b.branch, CAR, META),
    ).resolves.toBeDefined();
    await expect(
      prisma.vehicle.create({
        data: {
          tenantId: a.tenant.id,
          ownershipType: VehicleOwnershipType.TENANT_OWNED,
          homeBranchId: a.main.id,
          vehicleClassId: (
            await prisma.vehicleClass.findUniqueOrThrow({
              where: { code: 'B' },
            })
          ).id,
          registrationNumber: 'CAA-3250',
          make: 'X',
          model: 'Y',
          createdByTenantUserId: a.owner.id,
        },
      }),
    ).rejects.toThrow();
  });

  it('enforces ownership, retirement and tenant invariants in the database', async () => {
    const a = await school();
    const b = await school();
    const classB = await prisma.vehicleClass.findUniqueOrThrow({
      where: { code: 'B' },
    });
    const base = {
      tenantId: a.tenant.id,
      vehicleClassId: classB.id,
      make: 'X',
      model: 'Y',
      createdByTenantUserId: a.owner.id,
    };
    // TENANT_OWNED needs a home branch; EXTERNAL must not have one.
    await expect(
      prisma.vehicle.create({
        data: {
          ...base,
          registrationNumber: 'AA-1',
          ownershipType: VehicleOwnershipType.TENANT_OWNED,
        },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.vehicle.create({
        data: {
          ...base,
          registrationNumber: 'AA-2',
          ownershipType: VehicleOwnershipType.EXTERNAL,
          homeBranchId: a.main.id,
        },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.vehicle.create({
        data: {
          ...base,
          registrationNumber: 'AA-3',
          ownershipType: VehicleOwnershipType.EXTERNAL,
        },
      }),
    ).resolves.toBeDefined();
    // RETIRED ⇔ retiredAt.
    await expect(
      prisma.vehicle.create({
        data: {
          ...base,
          registrationNumber: 'AA-4',
          ownershipType: VehicleOwnershipType.TENANT_OWNED,
          homeBranchId: a.main.id,
          status: VehicleStatus.RETIRED,
        },
      }),
    ).rejects.toThrow();
    // Home branch of another tenant.
    await expect(
      prisma.vehicle.create({
        data: {
          ...base,
          registrationNumber: 'AA-5',
          ownershipType: VehicleOwnershipType.TENANT_OWNED,
          homeBranchId: b.main.id,
        },
      }),
    ).rejects.toThrow();
    // A reading of tenant A's vehicle tagged with tenant B.
    const vehicle = await service.create(a.actor, a.branch, CAR, META);
    await expect(
      prisma.vehicleOdometerReading.create({
        data: {
          tenantId: b.tenant.id,
          vehicleId: vehicle.vehicle.id,
          readingKm: 10,
          recordedAt: new Date(),
          sourceType: 'MANUAL',
        },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.vehicleOdometerReading.create({
        data: {
          tenantId: a.tenant.id,
          vehicleId: vehicle.vehicle.id,
          readingKm: -1,
          recordedAt: new Date(),
          sourceType: 'MANUAL',
        },
      }),
    ).rejects.toThrow();
  });

  it('keeps the odometer snapshot equal to the latest accepted reading', async () => {
    const { actor, branch } = await school();
    const { vehicle } = await service.create(
      actor,
      branch,
      { ...CAR, initialOdometerKm: 100 },
      META,
    );
    await service.recordOdometer(actor, vehicle.id, { readingKm: 250 }, META);
    await expect(
      service.recordOdometer(actor, vehicle.id, { readingKm: 200 }, META),
    ).rejects.toMatchObject({ code: 'ODOMETER_DECREASE' });
    await service.correctOdometer(
      actor,
      vehicle.id,
      { readingKm: 220, notes: 'Misread' },
      META,
    );
    const stored = await prisma.vehicle.findUniqueOrThrow({
      where: { id: vehicle.id },
      include: { odometerReadings: { orderBy: { recordedAt: 'asc' } } },
    });
    expect(stored.currentOdometerKm).toBe(220);
    expect(
      stored.odometerReadings.map((r) => [r.sourceType, r.readingKm]),
    ).toEqual([
      ['INITIAL', 100],
      ['MANUAL', 250],
      ['CORRECTION', 220],
    ]);
  });

  it('stores a maintenance record with its MAINTENANCE reading atomically', async () => {
    const { tenant, actor, branch } = await school();
    const { vehicle } = await service.create(
      actor,
      branch,
      { ...CAR, initialOdometerKm: 1000 },
      META,
    );
    const { record } = await maintenance.record(
      actor,
      vehicle.id,
      {
        maintenanceType: 'ROUTINE_SERVICE',
        description: 'Service',
        odometerKm: 1500,
        cost: '0012.5',
        nextServiceOdometerKm: 6500,
      },
      META,
    );
    const stored = await prisma.vehicleMaintenanceRecord.findUniqueOrThrow({
      where: { id: record.id },
    });
    expect(stored.cost?.toFixed(2)).toBe('12.50');
    const reading = await prisma.vehicleOdometerReading.findFirstOrThrow({
      where: { vehicleId: vehicle.id, sourceType: 'MAINTENANCE' },
    });
    expect(reading).toMatchObject({ sourceId: record.id, readingKm: 1500 });
    expect(
      (await prisma.vehicle.findUniqueOrThrow({ where: { id: vehicle.id } }))
        .currentOdometerKm,
    ).toBe(1500);

    // A rejected record leaves neither a record nor a reading behind.
    await expect(
      maintenance.record(
        actor,
        vehicle.id,
        { maintenanceType: 'REPAIR', description: 'x', odometerKm: 1200 },
        META,
      ),
    ).rejects.toMatchObject({ code: 'ODOMETER_DECREASE' });
    expect(
      await prisma.vehicleMaintenanceRecord.count({
        where: { tenantId: tenant.id },
      }),
    ).toBe(1);
    expect(
      await prisma.vehicleOdometerReading.count({
        where: { vehicleId: vehicle.id },
      }),
    ).toBe(2);
  });

  it('refuses cross-tenant and negative maintenance data in the database', async () => {
    const a = await school();
    const b = await school();
    const { vehicle } = await service.create(a.actor, a.branch, CAR, META);
    const base = {
      vehicleId: vehicle.id,
      maintenanceType: 'REPAIR' as const,
      performedAt: new Date(),
      description: 'x',
    };
    await expect(
      prisma.vehicleMaintenanceRecord.create({
        data: {
          ...base,
          tenantId: b.tenant.id,
          recordedByTenantUserId: b.owner.id,
        },
      }),
    ).rejects.toThrow();
    for (const extra of [
      { cost: '-1' },
      { odometerKm: -5 },
      { nextServiceOdometerKm: -5 },
    ]) {
      await expect(
        prisma.vehicleMaintenanceRecord.create({
          data: {
            ...base,
            ...extra,
            tenantId: a.tenant.id,
            recordedByTenantUserId: a.owner.id,
          },
        }),
      ).rejects.toThrow();
    }
  });
});
