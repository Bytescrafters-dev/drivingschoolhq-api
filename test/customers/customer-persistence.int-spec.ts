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
import { TransactionManager } from '../../src/prisma/transaction-manager.js';
import type { AuthenticatedTenantUser } from '../../src/tenant/auth/interfaces/authenticated-tenant-user.js';
import { createTestPrisma, resetDatabase } from '../support/database.js';
import { META } from '../support/fakes.js';
import { createPlatformAdmin } from '../support/platform-fixtures.js';
import {
  createBranch,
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

describe('Customer persistence (real database)', () => {
  let prisma: PrismaClient;
  let moduleRef: TestingModule;
  let customers: CustomersService;
  let tx: TransactionManager;

  beforeAll(async () => {
    prisma = createTestPrisma();
    moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    await moduleRef.init();
    customers = moduleRef.get(CustomersService);
    tx = moduleRef.get(TransactionManager);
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
    return { tenant, main, actor, branch };
  }

  it('numbers concurrent registrations sequentially per school', async () => {
    const a = await school();
    const b = await school();
    const nics = [
      '199112345678',
      '199212345678',
      '199312345678',
      '199412345678',
    ];
    const created = await Promise.all(
      nics.map((nicNumber) =>
        customers.create(a.actor, a.branch, { ...PERSON, nicNumber }, META),
      ),
    );
    expect(created.map((c) => c.customer.customerNumber).sort()).toEqual([
      'CUS-000001',
      'CUS-000002',
      'CUS-000003',
      'CUS-000004',
    ]);
    const other = await customers.create(b.actor, b.branch, PERSON, META);
    expect(other.customer.customerNumber).toBe('CUS-000001');
  });

  it('lets only one of two concurrent registrations of a person succeed', async () => {
    const { actor, branch } = await school();
    const results = await Promise.allSettled([
      customers.create(actor, branch, PERSON, META),
      customers.create(
        actor,
        branch,
        { ...PERSON, nicNumber: '199123405678' },
        META,
      ),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((r) => r.status === 'rejected');
    expect(rejected?.reason).toMatchObject({
      code: expect.stringMatching(
        /CUSTOMER_NIC_ALREADY_EXISTS|CONCURRENT_UPDATE/,
      ),
    });
    expect(await prisma.customer.count()).toBe(1);
  });

  it('rolls back the customer, conditions and number together', async () => {
    const { actor, branch, tenant } = await school();
    await expect(
      tx.run(async () => {
        await customers.create(
          actor,
          branch,
          { ...PERSON, drivingConditions: [{ type: 'HEARING_IMPAIRMENT' }] },
          META,
        );
        throw new Error('later step failed');
      }),
    ).rejects.toThrow('later step failed');
    expect(await prisma.customer.count()).toBe(0);
    expect(await prisma.customerDrivingCondition.count()).toBe(0);
    const next = await customers.create(actor, branch, PERSON, META);
    expect(next.customer.customerNumber).toBe('CUS-000001');
    expect(
      await prisma.tenantAuditLog.count({
        where: { tenantId: tenant.id, action: 'CUSTOMER_CREATED' },
      }),
    ).toBe(1);
  });

  it('enforces identity invariants and tenant-safe references in the database', async () => {
    const { actor, branch, tenant } = await school();
    const { customer } = await customers.create(actor, branch, PERSON, META);
    const base = {
      tenantId: tenant.id,
      registeredBranchId: branch.id,
      lastName: 'Silva',
      otherNames: 'Kamal',
      nameWithInitials: 'K. Silva',
      dateOfBirth: new Date('1990-01-01T00:00:00.000Z'),
      gender: 'MALE' as const,
      phone: '+94770000000',
      addressLine1: '1 Road',
      city: 'Galle',
      district: 'GALLE' as const,
      createdByTenantUserId: actor.id,
    };
    // No identity at all.
    await expect(
      prisma.customer.create({
        data: { ...base, customerNumber: 'CUS-000101' },
      }),
    ).rejects.toThrow();
    // Passport without its country.
    await expect(
      prisma.customer.create({
        data: {
          ...base,
          customerNumber: 'CUS-000102',
          passportNumber: 'N1234567',
        },
      }),
    ).rejects.toThrow();
    // Same canonical NIC in the same school.
    await expect(
      prisma.customer.create({
        data: {
          ...base,
          customerNumber: 'CUS-000103',
          nicNumber: '199123405678',
          nicKey: '199123405678',
        },
      }),
    ).rejects.toThrow();
    // Malformed phone.
    await expect(
      prisma.customer.create({
        data: {
          ...base,
          customerNumber: 'CUS-000104',
          nicNumber: '199512345678',
          nicKey: '199512345678',
          phone: '0771234567',
        },
      }),
    ).rejects.toThrow();
    // A branch of another school cannot be the registering branch.
    const other = await school();
    await expect(
      prisma.customer.create({
        data: {
          ...base,
          customerNumber: 'CUS-000105',
          nicNumber: '199612345678',
          nicKey: '199612345678',
          registeredBranchId: other.main.id,
        },
      }),
    ).rejects.toThrow();
    // Inactive needs the deactivation fields.
    await expect(
      prisma.customer.update({
        where: { id: customer.id },
        data: { status: 'INACTIVE' },
      }),
    ).rejects.toThrow();
  });

  it('allows the same identities in another school', async () => {
    const a = await school();
    const b = await school();
    const passport = {
      ...PERSON,
      passportNumber: 'N1234567',
      passportCountry: 'GB',
    };
    await customers.create(a.actor, a.branch, passport, META);
    await customers.create(b.actor, b.branch, passport, META);
    expect(await prisma.customer.count()).toBe(2);
  });

  it('searches by prefix, phone and name within the school', async () => {
    const { actor, branch } = await school();
    const kandy = await createBranch(prisma, { tenantId: actor.tenantId });
    await customers.create(
      actor,
      branch,
      { ...PERSON, passportNumber: 'N1234567', passportCountry: 'LK' },
      META,
    );
    await customers.create(
      actor,
      { ...branch, id: kandy.id },
      {
        ...PERSON,
        lastName: 'Fernando',
        nameWithInitials: 'A. Fernando',
        otherNames: 'Anushka',
        nicNumber: '200075012345',
        gender: 'FEMALE',
        dateOfBirth: '2000-09-06',
        phone: '+94712223333',
      },
      META,
    );
    const search = async (text: string) =>
      (
        await customers.list(actor, branch, {
          scope: 'SCHOOL',
          status: 'ACTIVE',
          search: text,
          sort: 'name',
          page: 1,
          pageSize: 20,
        })
      ).items.map((c) => c.lastName);
    expect(await search('19912')).toEqual(['Perera']);
    expect(await search('9123')).toEqual(['Perera']);
    expect(await search('n123')).toEqual(['Perera']);
    expect(await search('071 222')).toEqual(['Fernando']);
    expect(await search('ferN')).toEqual(['Fernando']);
    expect(await search('CUS-000002')).toEqual(['Fernando']);
    expect(await search('2345')).toEqual([]);
  });
});
