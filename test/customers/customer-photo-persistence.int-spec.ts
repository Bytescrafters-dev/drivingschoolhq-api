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
import { OBJECT_STORAGE } from '../../src/storage/interfaces/object-storage.js';
import {
  PENDING_UPLOAD_MAX_AGE_MS,
  StorageService,
  stagingKey,
} from '../../src/storage/storage.service.js';
import { TransactionManager } from '../../src/prisma/transaction-manager.js';
import type { AuthenticatedTenantUser } from '../../src/tenant/auth/interfaces/authenticated-tenant-user.js';
import { createTestPrisma, resetDatabase } from '../support/database.js';
import { META } from '../support/fakes.js';
import { createPlatformAdmin } from '../support/platform-fixtures.js';
import { InMemoryObjectStorage, JPEG_BYTES } from '../support/storage-fakes.js';
import {
  createTenant,
  createTenantUser,
  mainBranchOf,
} from '../support/tenancy-fixtures.js';

const PERSON: CreateCustomerInput = {
  lastName: 'Perera',
  otherNames: 'Nimal',
  nameWithInitials: 'N. Perera',
  nicNumber: '912345678V',
  dateOfBirth: '1991-08-21',
  gender: 'MALE',
  phone: '+94771234567',
  addressLine1: '12 Temple Road',
  city: 'Kandy',
  district: 'KANDY',
};

describe('Customer photo persistence (real database)', () => {
  let prisma: PrismaClient;
  let moduleRef: TestingModule;
  let customers: CustomersService;
  let storage: StorageService;
  const objects = new InMemoryObjectStorage();

  beforeAll(async () => {
    prisma = createTestPrisma();
    moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(OBJECT_STORAGE)
      .useValue(objects)
      .compile();
    await moduleRef.init();
    customers = moduleRef.get(CustomersService);
    storage = moduleRef.get(StorageService);
  });

  afterAll(async () => {
    await moduleRef.close();
    await prisma.$disconnect();
  });

  beforeEach(() => resetDatabase(prisma));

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
    return { actor, branch };
  }

  async function uploadedPhoto(actor: AuthenticatedTenantUser) {
    const { fileId } = await storage.createUpload(actor, {
      purpose: 'CUSTOMER_PHOTO',
      contentType: 'image/jpeg',
      sizeBytes: JPEG_BYTES.length,
      fileName: 'photo.jpg',
    });
    objects.put(stagingKey(actor.tenantId, fileId), JPEG_BYTES, 'image/jpeg');
    return fileId;
  }

  it('keeps a replaced photo row and blocks deleting a referenced file', async () => {
    const { actor, branch } = await school();
    const { customer } = await customers.create(actor, branch, PERSON, META);
    const first = await uploadedPhoto(actor);
    await customers.setProfilePhoto(actor, customer.id, first, META);
    const second = await uploadedPhoto(actor);
    await customers.setProfilePhoto(actor, customer.id, second, META);

    const rows = await prisma.storedFile.findMany({
      orderBy: { createdAt: 'asc' },
    });
    expect(rows.map((r) => [r.id, r.status])).toEqual([
      [first, 'AVAILABLE'],
      [second, 'AVAILABLE'],
    ]);
    await expect(
      prisma.storedFile.delete({ where: { id: second } }),
    ).rejects.toThrow();
  });

  it("cannot point a customer at another school's file", async () => {
    const a = await school();
    const b = await school();
    const { customer } = await customers.create(
      a.actor,
      a.branch,
      PERSON,
      META,
    );
    const foreign = await uploadedPhoto(b.actor);
    await expect(
      customers.setProfilePhoto(a.actor, customer.id, foreign, META),
    ).rejects.toMatchObject({ code: 'FILE_NOT_FOUND' });
    // The database refuses the cross-tenant reference too.
    await expect(
      prisma.customer.update({
        where: { id: customer.id },
        data: { profilePhotoFileId: foreign },
      }),
    ).rejects.toThrow();
  });

  it('lets only one customer claim an upload under concurrency', async () => {
    const { actor, branch } = await school();
    const { customer: a } = await customers.create(actor, branch, PERSON, META);
    const { customer: b } = await customers.create(
      actor,
      branch,
      { ...PERSON, nicNumber: '199512345678' },
      META,
    );
    const fileId = await uploadedPhoto(actor);
    const results = await Promise.allSettled([
      customers.setProfilePhoto(actor, a.id, fileId, META),
      customers.setProfilePhoto(actor, b.id, fileId, META),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(
      await prisma.customer.count({ where: { profilePhotoFileId: fileId } }),
    ).toBe(1);
  });

  it('enforces the storage key and status invariants', async () => {
    const { actor } = await school();
    const fileId = await uploadedPhoto(actor);
    await expect(
      prisma.storedFile.update({
        where: { id: fileId },
        data: {
          status: 'AVAILABLE',
          availableAt: new Date(),
          storageKey: `tenants/${actor.tenantId}/files/other/x`,
        },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.storedFile.update({
        where: { id: fileId },
        data: { status: 'AVAILABLE' },
      }),
    ).rejects.toThrow();
  });

  it('never removes an upload that is being attached', async () => {
    const { actor, branch } = await school();
    const { customer } = await customers.create(actor, branch, PERSON, META);
    const fileId = await uploadedPhoto(actor);
    await prisma.storedFile.update({
      where: { id: fileId },
      data: {
        createdAt: new Date(Date.now() - PENDING_UPLOAD_MAX_AGE_MS - 60_000),
      },
    });
    // Hold the attach transaction open (file row locked) while cleanup runs.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const tx = moduleRef.get(TransactionManager);
    const attaching = storage.attach(
      actor.tenantId,
      fileId,
      'CUSTOMER_PHOTO',
      (verified) =>
        tx.run(async () => {
          await storage.markAvailable(actor.tenantId, verified);
          await prisma.$executeRaw`SELECT 1`;
          await held;
        }),
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
    const cleanup = storage.removeAbandonedUploads();
    await new Promise((resolve) => setTimeout(resolve, 200));
    release();
    await attaching;
    expect(await cleanup).toBe(0);
    expect(
      (await prisma.storedFile.findUniqueOrThrow({ where: { id: fileId } }))
        .status,
    ).toBe('AVAILABLE');
    void customer;
  });

  it('removes only stale pending uploads', async () => {
    const { actor, branch } = await school();
    const { customer } = await customers.create(actor, branch, PERSON, META);
    const attached = await uploadedPhoto(actor);
    await customers.setProfilePhoto(actor, customer.id, attached, META);
    const stale = await uploadedPhoto(actor);
    const fresh = await uploadedPhoto(actor);
    const old = new Date(Date.now() - PENDING_UPLOAD_MAX_AGE_MS - 60_000);
    await prisma.storedFile.updateMany({
      where: { id: { in: [attached, stale] } },
      data: { createdAt: old },
    });

    expect(await storage.removeAbandonedUploads()).toBe(1);
    const left = (await prisma.storedFile.findMany()).map((f) => f.id).sort();
    expect(left).toEqual([attached, fresh].sort());
    expect(objects.deleted).toContain(stagingKey(actor.tenantId, stale));
  });
});
