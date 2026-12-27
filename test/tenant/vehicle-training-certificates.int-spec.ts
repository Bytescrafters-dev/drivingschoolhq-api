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
import { VehicleTrainingCertificatesService } from '../../src/tenant/vehicles/training-certificates/vehicle-training-certificates.service.js';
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

describe('Vehicle training certificates (real database)', () => {
  let prisma: PrismaClient;
  let moduleRef: TestingModule;
  let service: VehiclesService;
  let branchProfiles: BranchProfileService;
  let certificates: VehicleTrainingCertificatesService;

  beforeAll(async () => {
    prisma = createTestPrisma();
    moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    await moduleRef.init();
    service = moduleRef.get(VehiclesService);
    branchProfiles = moduleRef.get(BranchProfileService);
    certificates = moduleRef.get(VehicleTrainingCertificatesService);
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

  const ISSUED = '2026-01-10';
  const EXPIRY = '2027-01-09';

  it('stores one record for concurrent retries of the same request', async () => {
    const { actor, branch } = await school();
    const vehicle = await service.create(actor, branch, CAR, META);
    const input = {
      requestId: crypto.randomUUID(),
      certificateNumber: 'DMT-1',
      issuedDate: ISSUED,
      expiryDate: EXPIRY,
    };
    const results = await Promise.all(
      [1, 2, 3].map(() =>
        certificates.record(actor, vehicle.vehicle.id, input, META),
      ),
    );
    expect(new Set(results.map((r) => r.certificate.id)).size).toBe(1);
    expect(results.filter((r) => !r.replayed)).toHaveLength(1);
    expect(await prisma.vehicleTrainingCertificate.count()).toBe(1);
    expect(
      await prisma.tenantAuditLog.count({
        where: { action: 'VEHICLE_TRAINING_CERTIFICATE_RECORDED' },
      }),
    ).toBe(1);

    // Concurrent renewals with different requests both stay (history).
    await Promise.all(
      [1, 2].map(() =>
        certificates.record(
          actor,
          vehicle.vehicle.id,
          {
            requestId: crypto.randomUUID(),
            issuedDate: ISSUED,
            expiryDate: EXPIRY,
          },
          META,
        ),
      ),
    );
    expect(await prisma.vehicleTrainingCertificate.count()).toBe(3);
  });

  it('guards the history in the database', async () => {
    const { tenant, actor, branch } = await school();
    const vehicle = await service.create(actor, branch, CAR, META);
    const other = await service.create(
      actor,
      branch,
      { ...CAR, registrationNumber: 'CAB-1111' },
      META,
    );
    const { certificate } = await certificates.record(
      actor,
      vehicle.vehicle.id,
      {
        requestId: crypto.randomUUID(),
        issuedDate: ISSUED,
        expiryDate: EXPIRY,
      },
      META,
    );
    const where = { id: certificate.id };
    const base = {
      tenantId: tenant.id,
      vehicleId: vehicle.vehicle.id,
      recordedByTenantUserId: actor.id,
      issuedDate: new Date(ISSUED),
      expiryDate: new Date(EXPIRY),
    };

    await expect(
      prisma.vehicleTrainingCertificate.delete({ where }),
    ).rejects.toThrow(/cannot be deleted/);
    await expect(
      prisma.vehicleTrainingCertificate.update({
        where,
        data: { vehicleId: other.vehicle.id },
      }),
    ).rejects.toThrow(/keeps its vehicle/);
    await expect(
      prisma.vehicleTrainingCertificate.update({
        where,
        data: { expiryDate: new Date('2026-01-09') },
      }),
    ).rejects.toThrow(/dates_chk/);
    await expect(
      prisma.vehicleTrainingCertificate.update({
        where,
        data: { inspectionDate: new Date('2026-01-11') },
      }),
    ).rejects.toThrow(/dates_chk/);
    await expect(
      prisma.vehicleTrainingCertificate.update({
        where,
        data: { status: 'VOIDED' },
      }),
    ).rejects.toThrow(/void_chk/);
    await expect(
      prisma.vehicleTrainingCertificate.create({
        data: {
          ...base,
          clientRequestId: crypto.randomUUID(),
          certificateNumber: '  ',
        },
      }),
    ).rejects.toThrow(/texts_chk/);

    // A voided record is final.
    await prisma.vehicleTrainingCertificate.update({
      where,
      data: {
        status: 'VOIDED',
        voidReason: 'Entered in error',
        voidedAt: new Date(),
        voidedByTenantUserId: actor.id,
      },
    });
    await expect(
      prisma.vehicleTrainingCertificate.update({
        where,
        data: { notes: 'x' },
      }),
    ).rejects.toThrow(/voided and is final/);

    // Only the school's own vehicles hold certificates.
    const external = await prisma.vehicle.create({
      data: {
        tenantId: tenant.id,
        ownershipType: VehicleOwnershipType.EXTERNAL,
        vehicleClassId: vehicle.vehicle.vehicleClassId,
        registrationNumber: 'NB-1234',
        make: 'Toyota',
        model: 'HiAce',
        status: VehicleStatus.ACTIVE,
        createdByTenantUserId: actor.id,
      },
    });
    await expect(
      prisma.vehicleTrainingCertificate.create({
        data: {
          ...base,
          vehicleId: external.id,
          clientRequestId: crypto.randomUUID(),
        },
      }),
    ).rejects.toThrow(/tenant-owned vehicles only/);
  });
});
