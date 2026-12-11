import { Test, type TestingModule } from '@nestjs/testing';
import { AppModule } from '../../src/app.module.js';
import { addCalendarMonths } from '../../src/common/time/calendar-date.js';
import { CustomersService } from '../../src/customers/customers.service.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import {
  TenantRole,
  TenantUserBranchAccess,
} from '../../src/generated/prisma/enums.js';
import { ApplicationClassAmendmentsService } from '../../src/licence-applications/amendments/application-class-amendments.service.js';
import { LicenceApplicationsService } from '../../src/licence-applications/applications/licence-applications.service.js';
import {
  type RecordPermitInput,
  LearnerPermitsService,
} from '../../src/licence-applications/learner-permits/learner-permits.service.js';
import { OBJECT_STORAGE } from '../../src/storage/interfaces/object-storage.js';
import { TENANT_AUDIT_REPOSITORY } from '../../src/tenant/audit/interfaces/tenant-audit.repository.js';
import type { AuthenticatedTenantUser } from '../../src/tenant/auth/interfaces/authenticated-tenant-user.js';
import { BranchProfileService } from '../../src/tenant/branches/profile/branch-profile.service.js';
import { createTestPrisma, resetDatabase } from '../support/database.js';
import { META } from '../support/fakes.js';
import { InMemoryObjectStorage } from '../support/storage-fakes.js';
import { createPlatformAdmin } from '../support/platform-fixtures.js';
import {
  applicationTypeId,
  publishSeededVersions,
} from '../support/regulatory-fixtures.js';
import {
  createTenant,
  createTenantUser,
  mainBranchOf,
} from '../support/tenancy-fixtures.js';

describe('Learner permits (real database)', () => {
  let prisma: PrismaClient;
  let moduleRef: TestingModule;
  let applications: LicenceApplicationsService;
  let permits: LearnerPermitsService;
  const objects = new InMemoryObjectStorage();
  let versions: Record<string, string>;
  let nic = 0;

  beforeAll(async () => {
    prisma = createTestPrisma();
    moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(OBJECT_STORAGE)
      .useValue(objects)
      .compile();
    await moduleRef.init();
    applications = moduleRef.get(LicenceApplicationsService);
    permits = moduleRef.get(LearnerPermitsService);
  });

  afterAll(async () => {
    await moduleRef.close();
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    await resetDatabase(prisma);
    versions = await publishSeededVersions(prisma);
  });

  async function school() {
    const admin = await createPlatformAdmin(prisma);
    const tenant = await createTenant(prisma, admin.id);
    const main = await mainBranchOf(prisma, tenant.id);
    const user = await createTenantUser(prisma, {
      tenantId: tenant.id,
      role: TenantRole.OWNER,
      branchAccess: TenantUserBranchAccess.ALL,
      defaultBranchId: main.id,
      createdByPlatformAdminId: admin.id,
    });
    const actor: AuthenticatedTenantUser = {
      id: user.id,
      tenantId: tenant.id,
      email: user.email,
      fullName: user.fullName,
      role: user.role,
      sessionId: crypto.randomUUID(),
      mustChangePassword: false,
      branchAccess: user.branchAccess,
      defaultBranchId: main.id,
    };
    const branch = { id: main.id, tenantId: tenant.id, name: main.name };
    await moduleRef.get(BranchProfileService).recordLicence(
      actor,
      main.id,
      {
        licenceNumber: 'DS/WP/1',
        grade: 'C',
        issuedOn: '2026-01-15',
        expiresOn: '2028-01-14',
      },
      META,
    );
    return { actor, branch };
  }

  /** A draft for a new customer at LKR 25,000 (optional advance). */
  async function draft(
    s: Awaited<ReturnType<typeof school>>,
    advance?: string,
  ): Promise<string> {
    nic += 1;
    const { customer } = await moduleRef.get(CustomersService).create(
      s.actor,
      s.branch,
      {
        lastName: 'Perera',
        otherNames: 'Nimal',
        nameWithInitials: 'N. Perera',
        nicNumber: `19911234${String(nic).padStart(4, '0')}`,
        dateOfBirth: '1991-08-21',
        gender: 'MALE',
        phone: '+94771234567',
        addressLine1: '12 Temple Road',
        city: 'Kandy',
        district: 'KANDY',
      },
      META,
    );
    const result = await applications.create(
      s.actor,
      s.branch,
      {
        requestId: crypto.randomUUID(),
        customerId: customer.id,
        applicationTypeId: await applicationTypeId(
          prisma,
          'FIRST_LIGHT_LICENCE',
        ),
        expectedVersionId: versions.FIRST_LIGHT_LICENCE!,
        vehicleClassCodes: ['A', 'B'],
        packagePrice: { amount: '25000' },
        advancePayment: advance ? { amount: advance, method: 'CASH' } : null,
      },
      META,
    );
    return result.application.id;
  }

  const today = () =>
    new Date(
      `${new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10)}T00:00:00.000Z`,
    );

  /** An ACTIVE draft at LKR 25,000. */
  async function active(s: Awaited<ReturnType<typeof school>>) {
    const id = await draft(s);
    await prisma.licenceApplication.update({
      where: { id },
      data: { status: 'ACTIVE', activatedAt: new Date() },
    });
    return id;
  }

  const daysAgo = (n: number) => new Date(today().getTime() - n * 86_400_000);
  const classesOf = async (id: string) =>
    Object.fromEntries(
      (
        await prisma.applicationVehicleClass.findMany({
          where: { applicationId: id },
          include: { vehicleClass: true },
        })
      ).map((c) => [c.vehicleClass.code, c.id]),
    );
  const permitInput = (
    classIds: string[],
    issued = daysAgo(5),
  ): RecordPermitInput => ({
    requestId: crypto.randomUUID(),
    issuanceType: 'INITIAL',
    issuedDate: issued,
    expiryDate: addCalendarMonths(issued, 18),
    entitlements: classIds.map((applicationVehicleClassId) => ({
      applicationVehicleClassId,
      entitlementIssuedDate: issued,
    })),
    fileId: null,
    prerequisiteReconciliation: { reason: 'Passed elsewhere' },
  });
  const sequenceOf = async (id: string) =>
    (await prisma.licenceApplication.findUniqueOrThrow({ where: { id } }))
      .financialSequence;
  const replacement = (classId: string, fee?: number) => ({
    requestId: crypto.randomUUID(),
    issuanceType: 'REPLACEMENT' as const,
    scope: 'SELECTED_CLASSES' as const,
    issuedDate: daysAgo(1),
    expiryDate: addCalendarMonths(daysAgo(1), 18),
    entitlements: [
      {
        applicationVehicleClassId: classId,
        entitlementIssuedDate: daysAgo(1),
        continuity: 'NEW_PERIOD' as const,
      },
    ],
    fileId: null,
    priceChange:
      fee === undefined
        ? null
        : { amount: '1000', expectedFinancialSequence: fee, notes: null },
  });

  it('keeps one current entitlement per class under concurrent recordings and replacements', async () => {
    const s = await school();
    const id = await active(s);
    const { A, B } = await classesOf(id);

    const recordings = await Promise.allSettled([
      permits.record(s.actor, id, permitInput([A!]), META),
      permits.record(
        s.actor,
        id,
        { ...permitInput([A!]), issuanceType: 'ADDITIONAL_CLASS' },
        META,
      ),
    ]);
    expect(recordings.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(
      await prisma.learnerPermitEntitlement.count({
        where: { applicationVehicleClassId: A, isCurrent: true },
      }),
    ).toBe(1);
    const permitId = (
      recordings.find(
        (r) => r.status === 'fulfilled',
      ) as PromiseFulfilledResult<{
        permitId: string;
      }>
    ).value.permitId;

    const replacements = await Promise.allSettled([
      permits.subsequent(s.actor, permitId, replacement(A!), META),
      permits.subsequent(s.actor, permitId, replacement(A!), META),
    ]);
    expect(replacements.filter((r) => r.status === 'fulfilled')).toHaveLength(
      1,
    );
    const current = await prisma.learnerPermitEntitlement.findMany({
      where: { applicationVehicleClassId: A, isCurrent: true },
    });
    expect(current).toHaveLength(1);
    expect(current[0]!.previousEntitlementId).not.toBeNull();
    expect(
      await prisma.learnerPermitEntitlement.count({
        where: { applicationVehicleClassId: A },
      }),
    ).toBe(2);

    // A recording racing a withdrawal: either order leaves B consistent.
    const raced = await Promise.allSettled([
      permits.record(
        s.actor,
        id,
        { ...permitInput([B!]), issuanceType: 'ADDITIONAL_CLASS' },
        META,
      ),
      moduleRef.get(ApplicationClassAmendmentsService).amend(
        s.actor,
        id,
        {
          expectedFinancialSequence: await sequenceOf(id),
          withdraw: ['B'],
          reason: 'Customer request',
          price: { unchanged: true },
        },
        META,
      ),
    ]);
    expect(raced[1]!.status).toBe('fulfilled');
    const withdrawn = await prisma.applicationVehicleClass.findUniqueOrThrow({
      where: { id: B },
    });
    expect(withdrawn.status).toBe('WITHDRAWN');
    if (raced[0]!.status === 'rejected') {
      expect(raced[0].reason).toMatchObject({
        code: 'LEARNER_PERMIT_CLASS_WITHDRAWN',
      });
    }
    const stage = await prisma.applicationStage.findFirstOrThrow({
      where: { applicationId: id, stageType: 'LEARNER_PERMIT' },
    });
    // Only A counts now, and A is covered.
    expect(stage.progressStatus).toBe('COMPLETED');
  });

  it('guards permits, entitlements, events and fee links in the database', async () => {
    const s = await school();
    const id = await active(s);
    const { A, B } = await classesOf(id);
    const { permitId } = await permits.record(
      s.actor,
      id,
      permitInput([A!]),
      META,
    );
    const permit = await prisma.learnerPermit.findUniqueOrThrow({
      where: { id: permitId },
    });
    const entitlement = await prisma.learnerPermitEntitlement.findFirstOrThrow({
      where: { permitId },
    });

    // No deletes; identity and lineage are immutable.
    await expect(
      prisma.learnerPermit.delete({ where: { id: permitId } }),
    ).rejects.toThrow();
    await expect(
      prisma.learnerPermitEntitlement.delete({ where: { id: entitlement.id } }),
    ).rejects.toThrow();
    await expect(
      prisma.learnerPermitEntitlement.update({
        where: { id: entitlement.id },
        data: { applicationVehicleClassId: B },
      }),
    ).rejects.toThrow();
    // Expiry must follow issue; a new period starts on the class date.
    await expect(
      prisma.learnerPermit.update({
        where: { id: permitId },
        data: { expiryDate: permit.issuedDate },
      }),
    ).rejects.toThrow(/learner_permits_values_chk/);
    await expect(
      prisma.learnerPermitEntitlement.update({
        where: { id: entitlement.id },
        data: { recognisedLearnerSinceDate: daysAgo(30) },
      }),
    ).rejects.toThrow(/learner_entitlements_values_chk/);
    // A second current entitlement for the class.
    await expect(
      prisma.learnerPermitEntitlement.create({
        data: {
          tenantId: entitlement.tenantId,
          applicationId: id,
          permitId,
          applicationVehicleClassId: A!,
          entitlementIssuedDate: entitlement.entitlementIssuedDate,
          continuity: 'NEW_PERIOD',
          recognisedLearnerSinceDate: entitlement.entitlementIssuedDate,
          isCurrent: true,
          recordedByTenantUserId: s.actor.id,
        },
      }),
    ).rejects.toThrow();
    // An official status is final.
    await prisma.learnerPermit.update({
      where: { id: permitId },
      data: {
        status: 'REVOKED',
        statusReason: 'x',
        statusRecordedAt: new Date(),
        statusRecordedByTenantUserId: s.actor.id,
      },
    });
    await expect(
      prisma.learnerPermit.update({
        where: { id: permitId },
        data: {
          status: 'RECORDED',
          statusReason: null,
          statusRecordedAt: null,
          statusRecordedByTenantUserId: null,
        },
      }),
    ).rejects.toThrow();
    // Events are append-only.
    const event = await prisma.learnerPermitEvent.findFirstOrThrow({
      where: { permitId },
    });
    await expect(
      prisma.learnerPermitEvent.update({
        where: { id: event.id },
        data: { notes: 'changed' },
      }),
    ).rejects.toThrow();
    // A permit fee must name its permit.
    const latest =
      await prisma.applicationPackagePriceRevision.findFirstOrThrow({
        where: { applicationId: id },
      });
    await expect(
      prisma.applicationPackagePriceRevision.create({
        data: {
          tenantId: latest.tenantId,
          applicationId: id,
          revisionNumber: 9,
          sequence: 99,
          previousAmount: latest.agreedAmount,
          agreedAmount: '26000',
          reasonCode: 'LEARNER_PERMIT_FEE',
          notes: 'x',
          agreedByTenantUserId: s.actor.id,
        },
      }),
    ).rejects.toThrow(/package_price_revisions_learner_permit_chk/);
  });

  it('rolls back a replacement and its fee when the audit write fails', async () => {
    const s = await school();
    const id = await active(s);
    const { A } = await classesOf(id);
    const { permitId } = await permits.record(
      s.actor,
      id,
      permitInput([A!]),
      META,
    );
    const failing = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(TENANT_AUDIT_REPOSITORY)
      .useValue({
        append: async () => {
          throw new Error('audit store unavailable');
        },
      })
      .compile();
    await failing.init();
    try {
      await expect(
        failing
          .get(LearnerPermitsService)
          .subsequent(
            s.actor,
            permitId,
            replacement(A!, await sequenceOf(id)),
            META,
          ),
      ).rejects.toThrow('audit store unavailable');
    } finally {
      await failing.close();
    }
    expect(
      await prisma.learnerPermit.count({ where: { applicationId: id } }),
    ).toBe(1);
    const current = await prisma.learnerPermitEntitlement.findFirstOrThrow({
      where: { applicationVehicleClassId: A },
    });
    expect(current).toMatchObject({ isCurrent: true, status: 'RECORDED' });
    expect(
      await prisma.applicationPackagePriceRevision.count({
        where: { applicationId: id },
      }),
    ).toBe(1);
  });
});
