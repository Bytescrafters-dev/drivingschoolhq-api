import { Test, type TestingModule } from '@nestjs/testing';
import { AppModule } from '../../src/app.module.js';
import { CustomersService } from '../../src/customers/customers.service.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import {
  TenantRole,
  TenantUserBranchAccess,
} from '../../src/generated/prisma/enums.js';
import { LicenceApplicationsService } from '../../src/licence-applications/applications/licence-applications.service.js';
import { ApplicationDocumentsService } from '../../src/licence-applications/documents/application-documents.service.js';
import { OBJECT_STORAGE } from '../../src/storage/interfaces/object-storage.js';
import { StorageService } from '../../src/storage/storage.service.js';
import { TENANT_AUDIT_REPOSITORY } from '../../src/tenant/audit/interfaces/tenant-audit.repository.js';
import type { AuthenticatedTenantUser } from '../../src/tenant/auth/interfaces/authenticated-tenant-user.js';
import { BranchProfileService } from '../../src/tenant/branches/profile/branch-profile.service.js';
import { createTestPrisma, resetDatabase } from '../support/database.js';
import { META } from '../support/fakes.js';
import { InMemoryObjectStorage, PDF_BYTES } from '../support/storage-fakes.js';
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

describe('Application documents (real database)', () => {
  let prisma: PrismaClient;
  let moduleRef: TestingModule;
  let applications: LicenceApplicationsService;
  let documents: ApplicationDocumentsService;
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
    documents = moduleRef.get(ApplicationDocumentsService);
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

  /** An uploaded (not yet attached) PDF. */
  async function uploaded(s: Awaited<ReturnType<typeof school>>) {
    const { fileId, upload } = await moduleRef
      .get(StorageService)
      .createUpload(s.actor, {
        purpose: 'APPLICATION_DOCUMENT',
        contentType: 'application/pdf',
        sizeBytes: PDF_BYTES.length,
        fileName: 'scan.pdf',
      });
    objects.put(upload.fields.key!, PDF_BYTES, 'application/pdf');
    return fileId;
  }

  const items = (id: string) =>
    prisma.applicationDocument.findMany({
      where: { applicationId: id },
      orderBy: { sortOrder: 'asc' },
    });

  it('keeps one item per requirement, and the history and scans protected', async () => {
    const s = await school();
    const id = await draft(s);
    const [first] = await items(id);
    const { id: _id, createdAt: _c, updatedAt: _u, ...copy } = first!;
    await expect(
      prisma.applicationDocument.create({ data: copy }),
    ).rejects.toThrow();
    // A configured item can't be archived, nor be added by staff.
    await expect(
      prisma.applicationDocument.update({
        where: { id: first!.id },
        data: {
          removedAt: new Date(),
          removedByTenantUserId: s.actor.id,
          removalReason: 'x',
        },
      }),
    ).rejects.toThrow();

    const fileId = await uploaded(s);
    await documents.attachFile(s.actor, id, first!.id, fileId, META);
    // Detached, the scan stays referenced by the history.
    await documents.removeFile(s.actor, id, first!.id, META);
    await expect(
      prisma.storedFile.delete({ where: { id: fileId } }),
    ).rejects.toThrow();
    const event = await prisma.applicationDocumentEvent.findFirstOrThrow({
      where: { documentId: first!.id },
    });
    await expect(
      prisma.applicationDocumentEvent.update({
        where: { id: event.id },
        data: { notes: 'changed' },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.applicationDocumentEvent.delete({ where: { id: event.id } }),
    ).rejects.toThrow();
  });

  it('attaches one upload to one item even when two attaches race', async () => {
    const s = await school();
    const id = await draft(s);
    const [a, b] = await items(id);
    const fileId = await uploaded(s);
    const results = await Promise.allSettled([
      documents.attachFile(s.actor, id, a!.id, fileId, META),
      documents.attachFile(s.actor, id, b!.id, fileId, META),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await prisma.applicationDocument.count({ where: { fileId } })).toBe(
      1,
    );
  });

  it('rolls back collection when the audit write fails', async () => {
    const s = await school();
    const id = await draft(s);
    const [first] = await items(id);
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
          .get(ApplicationDocumentsService)
          .setCollection(s.actor, id, first!.id, { collected: true }, META),
      ).rejects.toThrow('audit store unavailable');
    } finally {
      await failing.close();
    }
    const after = await prisma.applicationDocument.findUniqueOrThrow({
      where: { id: first!.id },
    });
    expect(after.collectedAt).toBeNull();
    expect(
      await prisma.applicationDocumentEvent.count({
        where: { documentId: first!.id },
      }),
    ).toBe(0);
  });
});
