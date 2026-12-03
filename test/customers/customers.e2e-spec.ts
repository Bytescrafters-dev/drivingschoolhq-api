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

const NIMAL = {
  lastName: 'Perera',
  otherNames: 'Nimal Kumara',
  nameWithInitials: 'N. K. Perera',
  nicNumber: '912345678v',
  dateOfBirth: '1991-08-21',
  gender: 'MALE',
  phone: '077 123 4567',
  email: ' Nimal@Mail.LK ',
  addressLine1: '12 Temple Road',
  city: 'Kandy',
  district: 'KANDY',
};

const JOHN = {
  ...NIMAL,
  lastName: 'Smith',
  otherNames: 'John',
  nameWithInitials: 'J. Smith',
  nicNumber: undefined,
  passportNumber: 'gb 1234-567',
  passportCountry: 'gb',
  nationality: 'GB',
  phone: '+44 20 7946 0958',
  dateOfBirth: '1985-05-05',
};

interface School {
  tenantId: string;
  owner: string;
  mainBranchId: string;
}

describe('Customers (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let adminToken: string;
  let planPriceId: string;
  const http = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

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

  async function staff(
    dsCode: string,
    school: School,
    role: string,
  ): Promise<string> {
    const email = `${role.toLowerCase()}@school.lk`;
    await http()
      .post('/tenant/staff')
      .set(bearer(school.owner))
      .send({
        fullName: role,
        temporaryPassword: TEMP,
        email,
        role,
        branchAccess: 'SELECTED',
        branchIds: [school.mainBranchId],
        defaultBranchId: school.mainBranchId,
      })
      .expect(201);
    return firstLogin(dsCode, email);
  }

  const register = (token: string, branchId: string, body: object) =>
    http()
      .post('/tenant/customers')
      .set(bearer(token))
      .set('X-Branch-Id', branchId)
      .send(body);

  const list = (token: string, branchId: string, query: object = {}) =>
    http()
      .get('/tenant/customers')
      .set(bearer(token))
      .set('X-Branch-Id', branchId)
      .query(query);

  it('registers customers with NIC, passport or both, normalized', async () => {
    const s = await onboard('DS801');
    const nimal = await register(s.owner, s.mainBranchId, NIMAL).expect(201);
    expect(nimal.body).toMatchObject({
      customer: {
        customerNumber: 'CUS-000001',
        nicNumber: '912345678V',
        phone: '+94771234567',
        email: 'nimal@mail.lk',
        nationality: 'LK',
        dateOfBirth: '1991-08-21',
        registeredBranch: { id: s.mainBranchId },
        requiresSpecialDrivingAssessment: false,
        status: 'ACTIVE',
      },
      warnings: [],
    });
    expect(nimal.body.customer).not.toHaveProperty('nicKey');
    expect(nimal.body.customer).not.toHaveProperty('tenantId');

    const john = await register(s.owner, s.mainBranchId, JOHN).expect(201);
    expect(john.body.customer).toMatchObject({
      customerNumber: 'CUS-000002',
      nicNumber: null,
      passportNumber: 'GB1234567',
      passportCountry: 'GB',
      phone: '+442079460958',
    });

    await register(s.owner, s.mainBranchId, {
      ...NIMAL,
      nicNumber: '199512345678',
      passportNumber: 'N7654321',
      passportCountry: 'LK',
      dateOfBirth: '1995-05-04',
    }).expect(201);

    const neither = await register(s.owner, s.mainBranchId, {
      ...NIMAL,
      nicNumber: undefined,
    }).expect(400);
    expect(neither.body.code).toBe('CUSTOMER_IDENTITY_REQUIRED');
    const noCountry = await register(s.owner, s.mainBranchId, {
      ...JOHN,
      passportCountry: undefined,
      passportNumber: 'X1234567',
    }).expect(400);
    expect(noCountry.body.code).toBe('PASSPORT_COUNTRY_REQUIRED');
  });

  it('rejects malformed input instead of failing or storing it', async () => {
    const s = await onboard('DS814');
    for (const phone of ['+94123456', '+9477123456789', '0094 12']) {
      await register(s.owner, s.mainBranchId, { ...NIMAL, phone }).expect(400);
    }
    const noNationality = await register(s.owner, s.mainBranchId, {
      ...NIMAL,
      nationality: null,
    }).expect(400);
    expect(noNationality.body.code).toBe('VALIDATION_FAILED');
    const filter = await list(s.owner, s.mainBranchId, {
      registeredBranchId: s.mainBranchId,
    }).expect(400);
    expect(filter.body.code).toBe('INVALID_CUSTOMER_FILTER');
    expect(await prisma.customer.count()).toBe(0);
  });

  it('names the existing customer when an edit duplicates an identity', async () => {
    const s = await onboard('DS815');
    const nimal = await register(s.owner, s.mainBranchId, NIMAL).expect(201);
    const john = await register(s.owner, s.mainBranchId, JOHN).expect(201);
    const dup = await http()
      .patch(`/tenant/customers/${john.body.customer.id}`)
      .set(bearer(s.owner))
      .send({ nicNumber: '199123405678' })
      .expect(409);
    expect(dup.body).toMatchObject({
      code: 'CUSTOMER_NIC_ALREADY_EXISTS',
      details: { customerId: nimal.body.customer.id },
    });
  });

  it('warns on NIC mismatches but saves', async () => {
    const s = await onboard('DS802');
    const res = await register(s.owner, s.mainBranchId, {
      ...NIMAL,
      gender: 'FEMALE',
    }).expect(201);
    expect(res.body.warnings).toEqual([
      expect.objectContaining({ code: 'NIC_GENDER_MISMATCH' }),
    ]);
  });

  it('blocks duplicates within a school only, naming the existing customer', async () => {
    const a = await onboard('DS803');
    const b = await onboard('DS804');
    const nimal = await register(a.owner, a.mainBranchId, NIMAL).expect(201);
    await register(a.owner, a.mainBranchId, JOHN).expect(201);

    const dupNic = await register(a.owner, a.mainBranchId, {
      ...NIMAL,
      nicNumber: '199123405678',
    }).expect(409);
    expect(dupNic.body).toMatchObject({
      code: 'CUSTOMER_NIC_ALREADY_EXISTS',
      details: {
        customerId: nimal.body.customer.id,
        customerNumber: 'CUS-000001',
      },
    });
    const dupPassport = await register(a.owner, a.mainBranchId, {
      ...JOHN,
      passportNumber: 'GB1234567',
    }).expect(409);
    expect(dupPassport.body.code).toBe('CUSTOMER_PASSPORT_ALREADY_EXISTS');

    // Another school is a separate business.
    await register(b.owner, b.mainBranchId, NIMAL).expect(201);
    await register(b.owner, b.mainBranchId, JOHN).expect(201);
  });

  it('looks up exact identities without leaking other schools', async () => {
    const a = await onboard('DS805');
    const b = await onboard('DS806');
    const nimal = await register(a.owner, a.mainBranchId, NIMAL).expect(201);
    await register(a.owner, a.mainBranchId, JOHN).expect(201);
    const lookup = (token: string, query: object) =>
      http()
        .get('/tenant/customers/lookup')
        .set(bearer(token))
        .query(query)
        .expect(200);

    const byNew = await lookup(a.owner, { identity: '199123405678' });
    expect(byNew.body).toMatchObject({
      nic: {
        number: '199123405678',
        dateOfBirth: '1991-08-21',
        gender: 'MALE',
      },
      matches: [{ id: nimal.body.customer.id, status: 'ACTIVE' }],
    });
    expect(
      (await lookup(a.owner, { identity: '912345678V' })).body.matches,
    ).toHaveLength(1);
    expect(
      (await lookup(a.owner, { identity: 'gb1234567' })).body.matches,
    ).toHaveLength(1);
    expect(
      (await lookup(a.owner, { identity: 'GB1234567', passportCountry: 'IN' }))
        .body.matches,
    ).toHaveLength(0);
    // An unregistered NIC still returns the decoded details for prefill.
    const unknown = await lookup(a.owner, { identity: '200075012345' });
    expect(unknown.body).toMatchObject({
      nic: { dateOfBirth: '2000-09-06', gender: 'FEMALE' },
      matches: [],
    });
    expect(
      (await lookup(b.owner, { identity: '912345678V' })).body.matches,
    ).toEqual([]);
    const partial = await http()
      .get('/tenant/customers/lookup')
      .set(bearer(a.owner))
      .query({ identity: '9123' })
      .expect(400);
    expect(partial.body.code).toBe('INVALID_CUSTOMER_IDENTITY');
  });

  it('lists by registering branch or school-wide, with search', async () => {
    const s = await onboard('DS807');
    const kandy = (
      await http()
        .post('/tenant/branches')
        .set(bearer(s.owner))
        .send({
          name: 'Kandy Branch',
          address: '5 Peradeniya Road',
          district: 'KANDY',
          phone: '0812223333',
        })
        .expect(201)
    ).body.id as string;
    await register(s.owner, s.mainBranchId, NIMAL).expect(201);
    await register(s.owner, kandy, JOHN).expect(201);

    const main = await list(s.owner, s.mainBranchId).expect(200);
    expect(main.body.total).toBe(1);
    expect(main.body.items[0]).toMatchObject({
      lastName: 'Perera',
      registeredBranch: { id: s.mainBranchId },
    });
    expect(main.body.items[0]).not.toHaveProperty('addressLine1');
    expect(
      (await list(s.owner, s.mainBranchId, { scope: 'SCHOOL' }).expect(200))
        .body.total,
    ).toBe(2);
    expect(
      (
        await list(s.owner, s.mainBranchId, {
          scope: 'SCHOOL',
          registeredBranchId: kandy,
        }).expect(200)
      ).body.items.map((c: { lastName: string }) => c.lastName),
    ).toEqual(['Smith']);
    const search = async (text: string) =>
      (
        await list(s.owner, s.mainBranchId, {
          scope: 'SCHOOL',
          search: text,
        }).expect(200)
      ).body.items.map((c: { lastName: string }) => c.lastName);
    expect(await search('91234')).toEqual(['Perera']);
    // Old-format prefix finds a NIC stored in the new format.
    await register(s.owner, s.mainBranchId, {
      ...NIMAL,
      lastName: 'Bandara',
      nicNumber: '198512304567',
      dateOfBirth: '1985-05-03',
    }).expect(201);
    expect(await search('851234')).toEqual(['Bandara']);
    expect(await search('GB12')).toEqual(['Smith']);
    expect(await search('smi')).toEqual(['Smith']);
  });

  it('isolates customers and branches between schools', async () => {
    const a = await onboard('DS808');
    const b = await onboard('DS809');
    const nimal = await register(a.owner, a.mainBranchId, NIMAL).expect(201);
    const id = nimal.body.customer.id as string;

    expect(
      (
        await http()
          .get(`/tenant/customers/${id}`)
          .set(bearer(b.owner))
          .expect(404)
      ).body.code,
    ).toBe('CUSTOMER_NOT_FOUND');
    await http()
      .patch(`/tenant/customers/${id}`)
      .set(bearer(b.owner))
      .send({ lastName: 'Hacked' })
      .expect(404);
    await http()
      .post(`/tenant/customers/${id}/deactivate`)
      .set(bearer(b.owner))
      .send({ reason: 'x' })
      .expect(404);
    // Another school's branch cannot be the registering branch.
    expect(
      (await register(b.owner, a.mainBranchId, NIMAL).expect(403)).body.code,
    ).toBe('BRANCH_ACCESS_DENIED');
  });

  it('applies role permissions', async () => {
    const s = await onboard('DS810');
    const instructor = await staff('DS810', s, 'INSTRUCTOR');
    const desk = await staff('DS810', s, 'FRONT_DESK');
    const accountant = await staff('DS810', s, 'ACCOUNTANT');

    await register(instructor, s.mainBranchId, NIMAL).expect(403);
    const created = await register(desk, s.mainBranchId, {
      ...NIMAL,
      drivingConditions: [{ type: 'HEARING_IMPAIRMENT', note: 'Lip reads' }],
    }).expect(201);
    const id = created.body.customer.id as string;

    for (const token of [instructor, accountant]) {
      const seen = await http()
        .get(`/tenant/customers/${id}`)
        .set(bearer(token))
        .expect(200);
      expect(seen.body.drivingConditions).toEqual([
        { type: 'HEARING_IMPAIRMENT', note: 'Lip reads' },
      ]);
    }
    await http()
      .patch(`/tenant/customers/${id}`)
      .set(bearer(accountant))
      .send({ lastName: 'X' })
      .expect(403);
    await http()
      .post(`/tenant/customers/${id}/deactivate`)
      .set(bearer(desk))
      .send({ reason: 'Left' })
      .expect(403);
  });

  it('edits profile, identity and conditions with audit', async () => {
    const s = await onboard('DS811');
    const id = (await register(s.owner, s.mainBranchId, NIMAL).expect(201)).body
      .customer.id as string;

    const edited = await http()
      .patch(`/tenant/customers/${id}`)
      .set(bearer(s.owner))
      .send({
        lastName: 'Silva',
        heightCm: 172,
        bloodGroup: 'O_POS',
        passportNumber: 'N7654321',
        passportCountry: 'LK',
        email: null,
      })
      .expect(200);
    expect(edited.body.customer).toMatchObject({
      lastName: 'Silva',
      heightCm: 172,
      bloodGroup: 'O_POS',
      passportNumber: 'N7654321',
      email: null,
    });
    await http()
      .patch(`/tenant/customers/${id}`)
      .set(bearer(s.owner))
      .send({ lastName: null })
      .expect(400);

    const conditions = await http()
      .put(`/tenant/customers/${id}/driving-conditions`)
      .set(bearer(s.owner))
      .send({ conditions: [{ type: 'MONOCULAR_VISION' }] })
      .expect(200);
    expect(conditions.body.requiresSpecialDrivingAssessment).toBe(true);
    const cleared = await http()
      .put(`/tenant/customers/${id}/driving-conditions`)
      .set(bearer(s.owner))
      .send({ conditions: [] })
      .expect(200);
    expect(cleared.body.requiresSpecialDrivingAssessment).toBe(false);

    const audit = await prisma.tenantAuditLog.findMany({
      where: { tenantId: s.tenantId, targetId: id },
      orderBy: { createdAt: 'asc' },
    });
    expect(audit.map((a) => a.action)).toEqual([
      'CUSTOMER_CREATED',
      'CUSTOMER_UPDATED',
      'CUSTOMER_IDENTITY_CHANGED',
      'CUSTOMER_DRIVING_CONDITIONS_CHANGED',
      'CUSTOMER_DRIVING_CONDITIONS_CHANGED',
    ]);
    expect(JSON.stringify(audit[2]!.metadata)).not.toContain('N7654321');
    // Created at the working branch; later school-wide edits have no branch.
    expect(audit.map((a) => a.branchId)).toEqual([
      s.mainBranchId,
      null,
      null,
      null,
      null,
    ]);
  });

  it('deactivates without deleting, keeps lookup, and reactivates', async () => {
    const s = await onboard('DS812');
    const id = (await register(s.owner, s.mainBranchId, NIMAL).expect(201)).body
      .customer.id as string;

    const inactive = await http()
      .post(`/tenant/customers/${id}/deactivate`)
      .set(bearer(s.owner))
      .send({ reason: 'Moved abroad' })
      .expect(200);
    expect(inactive.body).toMatchObject({
      status: 'INACTIVE',
      deactivationReason: 'Moved abroad',
    });
    expect((await list(s.owner, s.mainBranchId).expect(200)).body.total).toBe(
      0,
    );
    expect(
      (await list(s.owner, s.mainBranchId, { status: 'ALL' }).expect(200)).body
        .total,
    ).toBe(1);
    expect(
      (
        await http()
          .patch(`/tenant/customers/${id}`)
          .set(bearer(s.owner))
          .send({ lastName: 'X' })
          .expect(409)
      ).body.code,
    ).toBe('CUSTOMER_INACTIVE');
    const found = await http()
      .get('/tenant/customers/lookup')
      .set(bearer(s.owner))
      .query({ identity: '912345678V' })
      .expect(200);
    expect(found.body.matches[0].status).toBe('INACTIVE');

    await http()
      .post(`/tenant/customers/${id}/reactivate`)
      .set(bearer(s.owner))
      .expect(200);
    expect((await list(s.owner, s.mainBranchId).expect(200)).body.total).toBe(
      1,
    );
    expect(await prisma.customer.count()).toBe(1);
  });

  it('keeps a suspended school read-only', async () => {
    const s = await onboard('DS813');
    await register(s.owner, s.mainBranchId, NIMAL).expect(201);
    await http()
      .post(`/platform/tenants/${s.tenantId}/suspend`)
      .set(bearer(adminToken))
      .send({ reason: 'COMPLIANCE' })
      .expect(200);

    expect(
      (await register(s.owner, s.mainBranchId, JOHN).expect(403)).body.code,
    ).toBe('TENANT_SUSPENDED');
    expect((await list(s.owner, s.mainBranchId).expect(200)).body.total).toBe(
      1,
    );
  });
});
