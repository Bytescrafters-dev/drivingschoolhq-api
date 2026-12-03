import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../../src/app.module.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import {
  PlanLimitCode,
  PlatformRole,
} from '../../src/generated/prisma/enums.js';
import { OBJECT_STORAGE } from '../../src/storage/interfaces/object-storage.js';
import { createTestPrisma, resetDatabase } from '../support/database.js';
import { createPlatformAdmin } from '../support/platform-fixtures.js';
import {
  InMemoryObjectStorage,
  JPEG_BYTES,
  PNG_BYTES,
} from '../support/storage-fakes.js';
import {
  createPlanPrice,
  createPricePlan,
} from '../support/tenancy-fixtures.js';

const ADMIN_PASSWORD = 'Fixture-Password-1';
const TEMP = 'Owner-Temp-Pass-1';
const REAL = 'Owner-Real-Pass-1';

const NIMAL = {
  lastName: 'Perera',
  otherNames: 'Nimal',
  nameWithInitials: 'N. Perera',
  nicNumber: '912345678V',
  dateOfBirth: '1991-08-21',
  gender: 'MALE',
  phone: '0771234567',
  addressLine1: '12 Temple Road',
  city: 'Kandy',
  district: 'KANDY',
};

interface School {
  tenantId: string;
  owner: string;
  mainBranchId: string;
}

describe('Customer profile photo (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let adminToken: string;
  let planPriceId: string;
  const objects = new InMemoryObjectStorage();
  const http = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  beforeAll(async () => {
    prisma = createTestPrisma();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(OBJECT_STORAGE)
      .useValue(objects)
      .compile();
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
    ]) {
      await prisma.planLimit.create({
        data: { planId: plan.id, code, value: null },
      });
    }
  });

  function login(dsCode: string, email: string, password: string) {
    return http().post('/tenant/auth/login').send({ dsCode, email, password });
  }

  async function firstLogin(dsCode: string, email: string): Promise<string> {
    const first = await login(dsCode, email, TEMP).expect(200);
    await http()
      .post('/tenant/auth/change-password')
      .set(bearer(first.body.accessToken))
      .send({ currentPassword: TEMP, newPassword: REAL })
      .expect(204);
    return (await login(dsCode, email, REAL).expect(200)).body
      .accessToken as string;
  }

  async function onboard(dsCode: string): Promise<School> {
    const created = await http()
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
    const owner = await firstLogin(dsCode, 'owner@school.lk');
    const me = await http().get('/tenant/auth/me').set(bearer(owner));
    return {
      tenantId: created.body.id as string,
      owner,
      mainBranchId: me.body.user.defaultBranchId as string,
    };
  }

  async function instructor(dsCode: string, school: School): Promise<string> {
    await http()
      .post('/tenant/staff')
      .set(bearer(school.owner))
      .send({
        fullName: 'Instructor',
        temporaryPassword: TEMP,
        email: 'instructor@school.lk',
        role: 'INSTRUCTOR',
        branchAccess: 'SELECTED',
        branchIds: [school.mainBranchId],
        defaultBranchId: school.mainBranchId,
      })
      .expect(201);
    return firstLogin(dsCode, 'instructor@school.lk');
  }

  async function customer(school: School): Promise<string> {
    return (
      await http()
        .post('/tenant/customers')
        .set(bearer(school.owner))
        .set('X-Branch-Id', school.mainBranchId)
        .send(NIMAL)
        .expect(201)
    ).body.customer.id as string;
  }

  /** Upload intent + the client's direct upload (simulated). */
  async function upload(
    token: string,
    bytes: Uint8Array = JPEG_BYTES,
    contentType = 'image/jpeg',
  ): Promise<string> {
    const res = await http()
      .post('/tenant/files/uploads')
      .set(bearer(token))
      .send({
        purpose: 'CUSTOMER_PHOTO',
        contentType,
        sizeBytes: bytes.length,
        fileName: 'photo.jpg',
      })
      .expect(201);
    objects.put(res.body.upload.fields.key as string, bytes, contentType);
    return res.body.fileId as string;
  }

  const setPhoto = (token: string, customerId: string, fileId: string) =>
    http()
      .put(`/tenant/customers/${customerId}/profile-photo`)
      .set(bearer(token))
      .send({ fileId });

  it('sets, shows, replaces and removes the photo, keeping old files', async () => {
    const s = await onboard('DS901');
    const id = await customer(s);

    const intent = await http()
      .post('/tenant/files/uploads')
      .set(bearer(s.owner))
      .send({
        purpose: 'CUSTOMER_PHOTO',
        contentType: 'image/jpeg',
        sizeBytes: JPEG_BYTES.length,
        fileName: 'nimal.jpg',
      })
      .expect(201);
    expect(intent.body).toMatchObject({
      fileId: expect.any(String),
      upload: {
        url: expect.any(String),
        fields: {
          key: `uploads/${s.tenantId}/${intent.body.fileId}`,
        },
        expiresAt: expect.any(String),
      },
    });
    const first = intent.body.fileId as string;

    // Attaching before the client uploads the bytes fails.
    expect((await setPhoto(s.owner, id, first).expect(409)).body.code).toBe(
      'FILE_NOT_UPLOADED',
    );
    objects.put(
      intent.body.upload.fields.key as string,
      JPEG_BYTES,
      'image/jpeg',
    );
    const set = await setPhoto(s.owner, id, first).expect(200);
    expect(set.body.profilePhoto).toMatchObject({ fileId: first });

    const shown = await http()
      .get(`/tenant/customers/${id}/profile-photo`)
      .set(bearer(s.owner))
      .expect(200);
    expect(shown.body).toMatchObject({
      url: expect.stringContaining(first),
      expiresAt: expect.any(String),
    });

    const list = await http()
      .get('/tenant/customers')
      .set(bearer(s.owner))
      .set('X-Branch-Id', s.mainBranchId)
      .expect(200);
    expect(list.body.items[0].profilePhoto).toMatchObject({ fileId: first });

    const second = await upload(s.owner, PNG_BYTES, 'image/png');
    await setPhoto(s.owner, id, second).expect(200);
    await http()
      .delete(`/tenant/customers/${id}/profile-photo`)
      .set(bearer(s.owner))
      .expect(200);
    await http()
      .get(`/tenant/customers/${id}/profile-photo`)
      .set(bearer(s.owner))
      .expect(404);

    expect(
      (await prisma.storedFile.findMany()).map((f) => f.status).sort(),
    ).toEqual(['AVAILABLE', 'AVAILABLE']);
    const audit = await prisma.tenantAuditLog.findMany({
      where: {
        tenantId: s.tenantId,
        action: { startsWith: 'CUSTOMER_PROFILE' },
      },
      orderBy: { createdAt: 'asc' },
    });
    expect(audit.map((a) => a.action)).toEqual([
      'CUSTOMER_PROFILE_PHOTO_SET',
      'CUSTOMER_PROFILE_PHOTO_CHANGED',
      'CUSTOMER_PROFILE_PHOTO_REMOVED',
    ]);
  });

  it('validates uploads', async () => {
    const s = await onboard('DS902');
    const id = await customer(s);
    const intent = (body: object) =>
      http()
        .post('/tenant/files/uploads')
        .set(bearer(s.owner))
        .send({
          purpose: 'CUSTOMER_PHOTO',
          contentType: 'image/jpeg',
          sizeBytes: 100,
          fileName: 'a.jpg',
          ...body,
        });
    expect(
      (await intent({ contentType: 'application/pdf' }).expect(400)).body.code,
    ).toBe('FILE_TYPE_NOT_ALLOWED');
    expect(
      (await intent({ sizeBytes: 6 * 1024 * 1024 }).expect(400)).body.code,
    ).toBe('FILE_TOO_LARGE');

    // A PNG uploaded as "image/jpeg" is caught by its signature.
    const disguised = await upload(s.owner, PNG_BYTES, 'image/jpeg');
    expect((await setPhoto(s.owner, id, disguised).expect(400)).body.code).toBe(
      'FILE_TYPE_MISMATCH',
    );

    // One upload, one use.
    const fileId = await upload(s.owner);
    await setPhoto(s.owner, id, fileId).expect(200);
    expect((await setPhoto(s.owner, id, fileId).expect(409)).body.code).toBe(
      'FILE_ALREADY_USED',
    );
  });

  it('lets every role view the photo but only managers change it', async () => {
    const s = await onboard('DS903');
    const id = await customer(s);
    await setPhoto(s.owner, id, await upload(s.owner)).expect(200);
    const teacher = await instructor('DS903', s);

    await http()
      .get(`/tenant/customers/${id}/profile-photo`)
      .set(bearer(teacher))
      .expect(200);
    await http()
      .post('/tenant/files/uploads')
      .set(bearer(teacher))
      .send({
        purpose: 'CUSTOMER_PHOTO',
        contentType: 'image/jpeg',
        sizeBytes: 100,
        fileName: 'a.jpg',
      })
      .expect(403);
    await http()
      .delete(`/tenant/customers/${id}/profile-photo`)
      .set(bearer(teacher))
      .expect(403);
  });

  it('isolates files and customers between schools', async () => {
    const a = await onboard('DS904');
    const b = await onboard('DS905');
    const aCustomer = await customer(a);
    const bCustomer = await customer(b);
    await setPhoto(a.owner, aCustomer, await upload(a.owner)).expect(200);

    // B cannot attach A's upload, nor touch or view A's customer photo.
    const aFile = await upload(a.owner);
    expect(
      (await setPhoto(b.owner, bCustomer, aFile).expect(404)).body.code,
    ).toBe('FILE_NOT_FOUND');
    await setPhoto(b.owner, aCustomer, await upload(b.owner)).expect(404);
    await http()
      .get(`/tenant/customers/${aCustomer}/profile-photo`)
      .set(bearer(b.owner))
      .expect(404);
  });

  it('keeps a suspended school read-only', async () => {
    const s = await onboard('DS906');
    const id = await customer(s);
    await setPhoto(s.owner, id, await upload(s.owner)).expect(200);
    await http()
      .post(`/platform/tenants/${s.tenantId}/suspend`)
      .set(bearer(adminToken))
      .send({ reason: 'COMPLIANCE' })
      .expect(200);

    const blocked = await http()
      .post('/tenant/files/uploads')
      .set(bearer(s.owner))
      .send({
        purpose: 'CUSTOMER_PHOTO',
        contentType: 'image/jpeg',
        sizeBytes: 100,
        fileName: 'a.jpg',
      })
      .expect(403);
    expect(blocked.body.code).toBe('TENANT_SUSPENDED');
    await http()
      .get(`/tenant/customers/${id}/profile-photo`)
      .set(bearer(s.owner))
      .expect(200);
  });
});
