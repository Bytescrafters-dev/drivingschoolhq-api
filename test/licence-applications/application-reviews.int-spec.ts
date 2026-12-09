import { Test, type TestingModule } from '@nestjs/testing';
import { AppModule } from '../../src/app.module.js';
import { CustomersService } from '../../src/customers/customers.service.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import {
  TenantRole,
  TenantUserBranchAccess,
} from '../../src/generated/prisma/enums.js';
import { LicenceApplicationsService } from '../../src/licence-applications/applications/licence-applications.service.js';
import { LICENCE_APPLICATION_REPOSITORY } from '../../src/licence-applications/applications/interfaces/licence-application.repository.js';
import { ApplicationEligibilityService } from '../../src/licence-applications/eligibility/application-eligibility.service.js';
import { TENANT_AUDIT_REPOSITORY } from '../../src/tenant/audit/interfaces/tenant-audit.repository.js';
import type { AuthenticatedTenantUser } from '../../src/tenant/auth/interfaces/authenticated-tenant-user.js';
import { BranchProfileService } from '../../src/tenant/branches/profile/branch-profile.service.js';
import { createTestPrisma, resetDatabase } from '../support/database.js';
import { META } from '../support/fakes.js';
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

describe('Application stages, reviews and activation (real database)', () => {
  let prisma: PrismaClient;
  let moduleRef: TestingModule;
  let applications: LicenceApplicationsService;
  let eligibility: ApplicationEligibilityService;
  let versions: Record<string, string>;
  let nic = 0;

  beforeAll(async () => {
    prisma = createTestPrisma();
    moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    await moduleRef.init();
    applications = moduleRef.get(LicenceApplicationsService);
    eligibility = moduleRef.get(ApplicationEligibilityService);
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

  /** Gives the draft's snapshot a photo and acknowledges what needs it. */
  async function readyToActivate(
    s: Awaited<ReturnType<typeof school>>,
    id: string,
  ) {
    const application = await prisma.licenceApplication.findUniqueOrThrow({
      where: { id },
    });
    const fileId = crypto.randomUUID();
    await prisma.storedFile.create({
      data: {
        id: fileId,
        tenantId: application.tenantId,
        purpose: 'CUSTOMER_PHOTO',
        contentType: 'image/jpeg',
        sizeBytes: 1000,
        originalFileName: 'me.jpg',
        status: 'AVAILABLE',
        availableAt: new Date(),
        storageKey: `tenants/${application.tenantId}/files/${fileId}/x`,
        uploadedByTenantUserId: s.actor.id,
      },
    });
    await prisma.customer.update({
      where: { id: application.customerId },
      data: { profilePhotoFileId: fileId },
    });
    await applications.refreshApplicantSnapshot(s.actor, id, META);
    const review = await eligibility.review(s.actor, id);
    await eligibility.acknowledge(
      s.actor,
      id,
      {
        items: review.items
          .filter((i) => i.requiresAcknowledgement)
          .map((i) => ({
            ruleId: i.ruleId,
            scopeKey: i.scopeKey,
            fingerprint: i.fingerprint,
          })),
      },
      META,
    );
  }

  it('keeps one stage per application, requirement and class', async () => {
    const s = await school();
    const id = await draft(s);
    const shared = await prisma.applicationStage.findFirstOrThrow({
      where: { applicationId: id, applicationVehicleClassId: null },
    });
    const perClass = await prisma.applicationStage.findFirstOrThrow({
      where: { applicationId: id, applicationVehicleClassId: { not: null } },
    });
    const { id: _a, createdAt: _b, updatedAt: _c, ...sharedCopy } = shared;
    const { id: _d, createdAt: _e, updatedAt: _f, ...classCopy } = perClass;
    await expect(
      prisma.applicationStage.create({ data: sharedCopy }),
    ).rejects.toThrow();
    await expect(
      prisma.applicationStage.create({ data: classCopy }),
    ).rejects.toThrow();
    // A shared stage can't point at a class, nor a class stage lack one.
    await expect(
      prisma.applicationStage.update({
        where: { id: shared.id },
        data: { applicationVehicleClassId: perClass.applicationVehicleClassId },
      }),
    ).rejects.toThrow();
    // Only CONDITIONAL stages take a determination.
    await expect(
      prisma.applicationStage.update({
        where: { id: shared.id },
        data: {
          resolvedApplicability: 'EXEMPT',
          determinedAt: new Date(),
          determinedByTenantUserId: s.actor.id,
          determinationNotes: 'x',
        },
      }),
    ).rejects.toThrow();
  });

  it('keeps reviews append-only', async () => {
    const s = await school();
    const id = await draft(s);
    await readyToActivate(s, id);
    const ack =
      await prisma.applicationEligibilityAcknowledgement.findFirstOrThrow({
        where: { applicationId: id },
      });
    await expect(
      prisma.applicationEligibilityAcknowledgement.update({
        where: { id: ack.id },
        data: { outcome: 'MET' },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.applicationEligibilityAcknowledgement.delete({
        where: { id: ack.id },
      }),
    ).rejects.toThrow();
  });

  it('refuses to activate an application without an agreed price', async () => {
    const s = await school();
    const id = await draft(s);
    // An application saved before pricing existed: no price revision.
    const repository = moduleRef.get(LICENCE_APPLICATION_REPOSITORY);
    const source = await prisma.licenceApplication.findUniqueOrThrow({
      where: { id },
      include: { applicantSnapshot: true },
    });
    await applications.cancel(
      s.actor,
      id,
      {
        reason: 'Replaced',
        expectedFinancialSequence: 1,
        financialDisposition: 'WAIVE_OUTSTANDING',
        financialReason: 'Test',
      },
      META,
    );
    const {
      id: _s,
      tenantId: _t,
      applicationId: _a,
      capturedAt,
      lockedAt: _l,
      ...snapshot
    } = source.applicantSnapshot!;
    const unpriced = await repository.create({
      tenantId: source.tenantId,
      branchId: source.branchId,
      customerId: source.customerId,
      applicationTypeVersionId: source.applicationTypeVersionId,
      applicationNumber: 'LA-000099',
      scanIdentifier: crypto.randomUUID(),
      createdByTenantUserId: s.actor.id,
      creationRequestId: crypto.randomUUID(),
      vehicleClassIds: [],
      snapshot,
      capturedAt,
      existingLicence: null,
    });
    await expect(
      applications.activate(s.actor, unpriced, META),
    ).rejects.toMatchObject({ code: 'APPLICATION_PACKAGE_PRICE_REQUIRED' });
  });

  it('activates once when activations race', async () => {
    const s = await school();
    const id = await draft(s);
    await readyToActivate(s, id);
    const results = await Promise.allSettled(
      [1, 2, 3].map(() => applications.activate(s.actor, id, META)),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(
      await prisma.tenantAuditLog.count({
        where: { targetId: id, action: 'LICENCE_APPLICATION_ACTIVATED' },
      }),
    ).toBe(1);
  });

  it('never activates on reviews made stale by a concurrent snapshot refresh', async () => {
    for (let round = 0; round < 3; round++) {
      const s = await school();
      const id = await draft(s);
      await readyToActivate(s, id);
      // A new date of birth makes the age reviews stale once refreshed.
      const application = await prisma.licenceApplication.findUniqueOrThrow({
        where: { id },
      });
      await prisma.customer.update({
        where: { id: application.customerId },
        data: { dateOfBirth: new Date('1990-01-01T00:00:00Z') },
      });
      const [activated, refreshed] = await Promise.allSettled([
        applications.activate(s.actor, id, META),
        applications.refreshApplicantSnapshot(s.actor, id, META),
      ]);
      // Serialised by the application lock: activation either wins (and
      // the refresh is refused on the now-active case) or loses to the
      // refresh (and finds the reviews stale).
      expect(
        [activated, refreshed].filter((r) => r.status === 'fulfilled'),
      ).toHaveLength(1);
      if (activated.status === 'rejected') {
        expect(activated.reason).toMatchObject({
          code: 'APPLICATION_ACKNOWLEDGEMENT_REQUIRED',
        });
      } else {
        expect((refreshed as PromiseRejectedResult).reason).toMatchObject({
          code: 'INVALID_APPLICATION_TRANSITION',
        });
      }
    }
  });

  it('rolls back an activation when the audit write fails', async () => {
    const s = await school();
    const id = await draft(s);
    await readyToActivate(s, id);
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
        failing.get(LicenceApplicationsService).activate(s.actor, id, META),
      ).rejects.toThrow('audit store unavailable');
    } finally {
      await failing.close();
    }
    const after = await prisma.licenceApplication.findUniqueOrThrow({
      where: { id },
      include: { applicantSnapshot: true },
    });
    expect(after.status).toBe('DRAFT');
    expect(after.applicantSnapshot!.lockedAt).toBeNull();
  });
});
