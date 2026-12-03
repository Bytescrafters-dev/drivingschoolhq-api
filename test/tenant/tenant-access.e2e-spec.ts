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
const NEWER = 'Owner-Newer-Pass-1';
const DS = 'DS700';

const NEW_BRANCH = {
  name: 'Kandy Branch',
  address: '5 Peradeniya Road',
  district: 'KANDY',
  phone: '0812223333',
};

describe('Tenant access enforcement (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let adminToken: string;
  let supportToken: string;
  let tenantId: string;
  let ownerToken: string;
  const http = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  function login(password: string) {
    return http()
      .post('/tenant/auth/login')
      .send({ dsCode: DS, email: 'owner@school.lk', password });
  }

  async function adminLogin(role: PlatformRole): Promise<string> {
    const admin = await createPlatformAdmin(prisma, {
      role,
      password: ADMIN_PASSWORD,
    });
    return (
      await http()
        .post('/platform/auth/login')
        .send({ email: admin.email, password: ADMIN_PASSWORD })
        .expect(200)
    ).body.accessToken as string;
  }

  const suspend = (token: string, body: object = { reason: 'COMPLIANCE' }) =>
    http()
      .post(`/platform/tenants/${tenantId}/suspend`)
      .set(bearer(token))
      .send(body);
  const restore = (token: string) =>
    http()
      .post(`/platform/tenants/${tenantId}/restore-access`)
      .set(bearer(token))
      .send({ note: 'Resolved' });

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
    adminToken = await adminLogin(PlatformRole.SUPER_ADMIN);
    supportToken = await adminLogin(PlatformRole.SUPPORT);
    const adminId = (await prisma.platformAdminUser.findFirstOrThrow({
      where: { role: PlatformRole.SUPER_ADMIN },
    }))!.id;
    const plan = await createPricePlan(prisma, adminId);
    const planPriceId = (await createPlanPrice(prisma, plan.id)).id;
    for (const code of [
      PlanLimitCode.MAX_BRANCHES,
      PlanLimitCode.MAX_STAFF_USERS,
    ]) {
      await prisma.planLimit.create({
        data: { planId: plan.id, code, value: null },
      });
    }
    const created = await http()
      .post('/platform/tenants')
      .set(bearer(adminToken))
      .send({
        tenant: {
          dsCode: DS,
          name: 'School',
          displayName: 'School',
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
    tenantId = created.body.id as string;
    const first = await login(TEMP).expect(200);
    await http()
      .post('/tenant/auth/change-password')
      .set(bearer(first.body.accessToken))
      .send({ currentPassword: TEMP, newPassword: REAL })
      .expect(204);
    ownerToken = (await login(REAL).expect(200)).body.accessToken as string;
  });

  it('makes a suspended school read-only until access is restored', async () => {
    const suspended = await suspend(adminToken, {
      reason: 'MANUAL_ADMIN_SUSPENSION',
      note: 'Contract review',
    }).expect(200);
    expect(suspended.body.access).toMatchObject({
      status: 'SUSPENDED',
      suspensionReason: 'MANUAL_ADMIN_SUSPENSION',
      suspensionNote: 'Contract review',
    });

    // The existing session keeps working for reads.
    const me = await http()
      .get('/tenant/auth/me')
      .set(bearer(ownerToken))
      .expect(200);
    expect(me.body.tenant.accessStatus).toBe('SUSPENDED');
    await http().get('/tenant/branches').set(bearer(ownerToken)).expect(200);

    // Business writes are blocked centrally.
    const blocked = await http()
      .post('/tenant/branches')
      .set(bearer(ownerToken))
      .send(NEW_BRANCH)
      .expect(403);
    expect(blocked.body.code).toBe('TENANT_SUSPENDED');
    await http()
      .patch('/tenant/me')
      .set(bearer(ownerToken))
      .send({ fullName: 'Renamed' })
      .expect(403);
    // The default branch is a personal preference, allowed while suspended.
    await http()
      .patch('/tenant/me/default-branch')
      .set(bearer(ownerToken))
      .send({ branchId: me.body.user.defaultBranchId })
      .expect(200);

    // Users can still sign in, change their own password and sign out.
    await http()
      .post('/tenant/auth/change-password')
      .set(bearer(ownerToken))
      .send({ currentPassword: REAL, newPassword: NEWER })
      .expect(204);
    const token = (await login(NEWER).expect(200)).body.accessToken as string;
    await http().post('/tenant/auth/logout').set(bearer(token)).expect(204);

    const restored = await restore(adminToken).expect(200);
    expect(restored.body.access).toMatchObject({
      status: 'ACTIVE',
      suspensionReason: null,
    });
    const again = (await login(NEWER).expect(200)).body.accessToken as string;
    await http()
      .post('/tenant/branches')
      .set(bearer(again))
      .send(NEW_BRANCH)
      .expect(201);

    const actions = await prisma.platformAuditLog.findMany({
      where: {
        tenantId,
        action: { in: ['TENANT_SUSPENDED', 'TENANT_ACCESS_RESTORED'] },
      },
      orderBy: { createdAt: 'asc' },
    });
    expect(actions.map((a) => a.action)).toEqual([
      'TENANT_SUSPENDED',
      'TENANT_ACCESS_RESTORED',
    ]);
  });

  it('keeps full access during a grace period and fails closed without an access record', async () => {
    await prisma.tenantAccess.update({
      where: { tenantId },
      data: { status: 'GRACE_PERIOD' },
    });
    await http()
      .post('/tenant/branches')
      .set(bearer(ownerToken))
      .send(NEW_BRANCH)
      .expect(201);

    await prisma.tenantAccess.delete({ where: { tenantId } });
    await http().get('/tenant/branches').set(bearer(ownerToken)).expect(200);
    const blocked = await http()
      .post('/tenant/branches')
      .set(bearer(ownerToken))
      .send({ ...NEW_BRANCH, name: 'Galle Branch' })
      .expect(403);
    expect(blocked.body.code).toBe('TENANT_SUSPENDED');
  });

  it('only lets platform admins with TENANT_ACCESS_MANAGE suspend', async () => {
    await suspend(supportToken).expect(403);
    await restore(supportToken).expect(403);
    await suspend(ownerToken).expect(401);
  });

  it('validates the suspension transitions and reasons', async () => {
    const reserved = await suspend(adminToken, {
      reason: 'PAYMENT_OVERDUE',
    }).expect(400);
    expect(reserved.body.code).toBe('VALIDATION_FAILED');
    expect((await restore(adminToken).expect(409)).body.code).toBe(
      'TENANT_NOT_SUSPENDED',
    );
    await suspend(adminToken).expect(200);
    expect((await suspend(adminToken).expect(409)).body.code).toBe(
      'TENANT_ALREADY_SUSPENDED',
    );
  });

  it('enforces the suspension reason at the database', async () => {
    await expect(
      prisma.tenantAccess.update({
        where: { tenantId },
        data: { status: 'SUSPENDED' },
      }),
    ).rejects.toThrow();
  });
});
