import { Test, type TestingModule } from '@nestjs/testing';
import { AppModule } from '../../src/app.module.js';
import {
  type CreateCustomerInput,
  CustomersService,
} from '../../src/customers/customers.service.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import {
  TenantRole,
  TenantUserBranchAccess,
} from '../../src/generated/prisma/enums.js';
import { LicenceApplicationsService } from '../../src/licence-applications/applications/licence-applications.service.js';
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

const PERSON: CreateCustomerInput = {
  lastName: 'Perera',
  otherNames: 'Nimal Kumara',
  nameWithInitials: 'N. K. Perera',
  nicNumber: '912345678V',
  dateOfBirth: '1991-08-21',
  gender: 'MALE',
  phone: '+94771234567',
  addressLine1: '12 Temple Road',
  city: 'Kandy',
  district: 'KANDY',
};

describe('Licence application persistence (real database)', () => {
  let prisma: PrismaClient;
  let moduleRef: TestingModule;
  let applications: LicenceApplicationsService;
  let customers: CustomersService;
  let versions: Record<string, string>;

  beforeAll(async () => {
    prisma = createTestPrisma();
    moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    await moduleRef.init();
    applications = moduleRef.get(LicenceApplicationsService);
    customers = moduleRef.get(CustomersService);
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
    return { tenant, actor, branch };
  }

  /** A fresh form submission (new request id) with an agreed price. */
  async function input(customerId: string) {
    return {
      requestId: crypto.randomUUID(),
      packagePrice: { amount: '25000' },
      customerId,
      applicationTypeId: await applicationTypeId(prisma, 'FIRST_LIGHT_LICENCE'),
      expectedVersionId: versions.FIRST_LIGHT_LICENCE!,
      vehicleClassCodes: ['B'],
    };
  }

  it('lets exactly one of several concurrent creates open an application for a customer', async () => {
    const { actor, branch } = await school();
    const { customer } = await customers.create(actor, branch, PERSON, META);
    const bodies = await Promise.all([1, 2, 3].map(() => input(customer.id)));

    const results = await Promise.allSettled(
      bodies.map((body) => applications.create(actor, branch, body, META)),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    for (const r of results.filter((r) => r.status === 'rejected')) {
      expect((r as PromiseRejectedResult).reason).toMatchObject({
        code: expect.stringMatching(
          /CUSTOMER_HAS_OPEN_APPLICATION|CONCURRENT_UPDATE/,
        ),
      });
    }
    expect(await prisma.licenceApplication.count()).toBe(1);
    expect(await prisma.applicantSnapshot.count()).toBe(1);
  });

  it('numbers concurrent applications of different customers without gaps', async () => {
    const { actor, branch } = await school();
    const ids = [];
    for (const [i, nic] of [
      '199112345678',
      '199212345678',
      '199312345678',
      '199412345678',
    ].entries()) {
      ids.push(
        (
          await customers.create(
            actor,
            branch,
            { ...PERSON, nicNumber: nic, lastName: `P${i}` },
            META,
          )
        ).customer.id,
      );
    }
    const created = await Promise.all(
      ids.map(async (id) =>
        applications.create(actor, branch, await input(id), META),
      ),
    );
    expect(created.map((c) => c.application.applicationNumber).sort()).toEqual([
      'LA-000001',
      'LA-000002',
      'LA-000003',
      'LA-000004',
    ]);
  });

  it('serialises opening an application with deactivating the customer', async () => {
    const { actor, branch } = await school();
    const { customer } = await customers.create(actor, branch, PERSON, META);
    const body = await input(customer.id);

    const [opened, deactivated] = await Promise.allSettled([
      applications.create(actor, branch, body, META),
      customers.deactivate(actor, customer.id, 'Left', META),
    ]);
    const stored = await prisma.customer.findUniqueOrThrow({
      where: { id: customer.id },
    });
    const open = await prisma.licenceApplication.count({
      where: { customerId: customer.id, status: 'DRAFT' },
    });
    // Never an inactive customer with an open application.
    expect(stored.status === 'INACTIVE' && open > 0).toBe(false);
    expect(
      [opened, deactivated].filter((r) => r.status === 'fulfilled'),
    ).toHaveLength(1);
  });

  it('enforces the one-open rule, tenant-safe references and lifecycle in the database', async () => {
    const a = await school();
    const b = await school();
    const { customer } = await customers.create(
      a.actor,
      a.branch,
      PERSON,
      META,
    );
    const first = await applications.create(
      a.actor,
      a.branch,
      await input(customer.id),
      META,
    );
    const base = {
      tenantId: a.tenant.id,
      branchId: a.branch.id,
      customerId: customer.id,
      applicationTypeVersionId: versions.FIRST_LIGHT_LICENCE!,
      createdByTenantUserId: a.actor.id,
    };

    // A second open application for the customer.
    await expect(
      prisma.licenceApplication.create({
        data: {
          ...base,
          applicationNumber: 'LA-000099',
          scanIdentifier: crypto.randomUUID(),
          status: 'ON_HOLD',
          activatedAt: new Date(),
        },
      }),
    ).rejects.toThrow();
    // Another tenant's branch.
    await expect(
      prisma.licenceApplication.create({
        data: {
          ...base,
          branchId: b.branch.id,
          applicationNumber: 'LA-000098',
          scanIdentifier: crypto.randomUUID(),
          status: 'CANCELLED',
          finalizedAt: new Date(),
          finalizedByTenantUserId: a.actor.id,
        },
      }),
    ).rejects.toThrow();
    // A final status without who/when, or a draft that was activated.
    await expect(
      prisma.licenceApplication.update({
        where: { id: first.application.id },
        data: { status: 'CANCELLED' },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.licenceApplication.update({
        where: { id: first.application.id },
        data: { activatedAt: new Date() },
      }),
    ).rejects.toThrow();
    // The scan identifier is globally unique.
    const { customer: other } = await customers.create(
      b.actor,
      b.branch,
      PERSON,
      META,
    );
    await expect(
      prisma.licenceApplication.create({
        data: {
          tenantId: b.tenant.id,
          branchId: b.branch.id,
          customerId: other.id,
          applicationTypeVersionId: versions.FIRST_LIGHT_LICENCE!,
          createdByTenantUserId: b.actor.id,
          applicationNumber: 'LA-000001',
          scanIdentifier: first.application.scanIdentifier,
        },
      }),
    ).rejects.toThrow();
    // The pinned version can never be deleted or rewritten.
    await expect(
      prisma.licenceApplicationTypeVersion.delete({
        where: { id: versions.FIRST_LIGHT_LICENCE! },
      }),
    ).rejects.toThrow();
  });

  it("keeps the snapshot photo: the customer's replaced photo file stays protected", async () => {
    const { actor, branch, tenant } = await school();
    const { customer } = await customers.create(actor, branch, PERSON, META);
    const fileId = crypto.randomUUID();
    const file = await prisma.storedFile.create({
      data: {
        id: fileId,
        tenantId: tenant.id,
        purpose: 'CUSTOMER_PHOTO',
        contentType: 'image/jpeg',
        sizeBytes: 1000,
        originalFileName: 'me.jpg',
        status: 'AVAILABLE',
        availableAt: new Date(),
        storageKey: `tenants/${tenant.id}/files/${fileId}/x`,
        uploadedByTenantUserId: actor.id,
      },
    });
    await prisma.customer.update({
      where: { id: customer.id },
      data: { profilePhotoFileId: file.id },
    });
    const created = await applications.create(
      actor,
      branch,
      await input(customer.id),
      META,
    );
    expect(created.application.applicantSnapshot.photoFileId).toBe(file.id);

    // The customer drops the photo; the application still references it.
    await customers.removeProfilePhoto(actor, customer.id, META);
    const reread = await applications.get(actor, created.application.id);
    expect(reread.application.applicantSnapshot.photoFileId).toBe(file.id);
    await expect(
      prisma.storedFile.delete({ where: { id: file.id } }),
    ).rejects.toThrow();
  });

  it('keeps a DMT barcode on one application per school, also under concurrent saves', async () => {
    const { actor, branch } = await school();
    const ids: string[] = [];
    for (const nicNumber of ['912345678V', '199012345678']) {
      const { customer } = await customers.create(
        actor,
        branch,
        { ...PERSON, nicNumber },
        META,
      );
      ids.push(
        (
          await applications.create(
            actor,
            branch,
            await input(customer.id),
            META,
          )
        ).application.id,
      );
    }
    const results = await Promise.allSettled(
      ids.map((id) =>
        applications.setDmtLodgement(
          actor,
          id,
          { date: '2026-12-01', barcode: '16616916' },
          META,
        ),
      ),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected');
    expect((rejected as PromiseRejectedResult).reason).toMatchObject({
      code: 'DMT_BARCODE_ALREADY_USED',
    });
    expect(
      await prisma.licenceApplication.count({
        where: { dmtBarcode: '16616916' },
      }),
    ).toBe(1);

    // The database rules on their own.
    const [first, second] = ids as [string, string];
    const holder = (
      await prisma.licenceApplication.findFirstOrThrow({
        where: { dmtBarcode: '16616916' },
      })
    ).id;
    const free = holder === first ? second : first;
    await expect(
      prisma.licenceApplication.update({
        where: { id: free },
        data: {
          dmtApplicationDate: new Date('2026-12-01'),
          dmtBarcode: '16616916',
        },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.licenceApplication.update({
        where: { id: free },
        data: {
          dmtApplicationDate: new Date('2026-12-01'),
          dmtBarcode: '1661A916',
        },
      }),
    ).rejects.toThrow(/dmt_barcode_chk/);
    await expect(
      prisma.licenceApplication.update({
        where: { id: free },
        data: { dmtApplicationDate: null, dmtBarcode: '22222222' },
      }),
    ).rejects.toThrow(/dmt_barcode_date_chk/);
    await expect(
      prisma.licenceApplication.update({
        where: { id: holder },
        data: { dmtApplicationDate: null },
      }),
    ).rejects.toThrow(/dmt_barcode_date_chk/);
  });

  it('keeps every concurrent colour-label change, and the database refuses non-canonical sets', async () => {
    const { actor, branch } = await school();
    const { customer } = await customers.create(actor, branch, PERSON, META);
    const id = (
      await applications.create(actor, branch, await input(customer.id), META)
    ).application.id;

    // Different colours at once: the row lock serialises them, none is lost.
    await Promise.all(
      (['YELLOW', 'RED', 'BLUE', 'PURPLE'] as const).map((color) =>
        applications.setColorLabel(actor, id, { color, selected: true }, META),
      ),
    );
    const labelsOf = async () =>
      (await prisma.licenceApplication.findUniqueOrThrow({ where: { id } }))
        .labels;
    expect(await labelsOf()).toEqual(['RED', 'BLUE', 'PURPLE', 'YELLOW']);

    // Mixed adds, removes and retries of the same change at once.
    await Promise.all([
      applications.setColorLabel(
        actor,
        id,
        { color: 'GREEN', selected: true },
        META,
      ),
      applications.setColorLabel(
        actor,
        id,
        { color: 'GREEN', selected: true },
        META,
      ),
      applications.setColorLabel(
        actor,
        id,
        { color: 'BLUE', selected: false },
        META,
      ),
      applications.setColorLabel(
        actor,
        id,
        { color: 'BLUE', selected: false },
        META,
      ),
    ]);
    expect(await labelsOf()).toEqual(['RED', 'GREEN', 'PURPLE', 'YELLOW']);
    // Real changes only: 4 adds, then GREEN once and BLUE once.
    expect(
      await prisma.tenantAuditLog.count({
        where: { action: 'LICENCE_APPLICATION_LABEL_CHANGED', targetId: id },
      }),
    ).toBe(6);

    // The database rule on its own: no duplicates, no other order.
    await expect(
      prisma.licenceApplication.update({
        where: { id },
        data: { labels: { set: ['RED', 'RED'] } },
      }),
    ).rejects.toThrow(/labels_chk/);
    await expect(
      prisma.licenceApplication.update({
        where: { id },
        data: { labels: { set: ['YELLOW', 'RED'] } },
      }),
    ).rejects.toThrow(/labels_chk/);
    await expect(
      prisma.$executeRaw`UPDATE licence_applications SET labels = ARRAY['RED', NULL]::"ApplicationColorLabel"[] WHERE id = ${id}::uuid`,
    ).rejects.toThrow(/labels_chk/);
    await prisma.licenceApplication.update({
      where: { id },
      data: { labels: { set: [] } },
    });
    expect(await labelsOf()).toEqual([]);
  });

  it('rolls the application back when the audit write fails', async () => {
    const { actor, branch } = await school();
    const { customer } = await customers.create(actor, branch, PERSON, META);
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
          .get(LicenceApplicationsService)
          .create(actor, branch, await input(customer.id), META),
      ).rejects.toThrow('audit store unavailable');
    } finally {
      await failing.close();
    }
    expect(await prisma.licenceApplication.count()).toBe(0);
    expect(await prisma.applicantSnapshot.count()).toBe(0);
    expect(await prisma.applicationVehicleClass.count()).toBe(0);
    // The number was given back.
    const next = await applications.create(
      actor,
      branch,
      await input(customer.id),
      META,
    );
    expect(next.application.applicationNumber).toBe('LA-000001');
  });
});
