import { Test, type TestingModule } from '@nestjs/testing';
import { AppModule } from '../../src/app.module.js';
import { CustomersService } from '../../src/customers/customers.service.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import {
  TenantRole,
  TenantUserBranchAccess,
} from '../../src/generated/prisma/enums.js';
import { ApplicationClassAmendmentsService } from '../../src/licence-applications/amendments/application-class-amendments.service.js';
import { LicenceApplicationsService } from '../../src/licence-applications/applications/licence-applications.service.js';
import { ApplicationFinancesService } from '../../src/licence-applications/finances/application-finances.service.js';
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

describe('Application finances (real database)', () => {
  let prisma: PrismaClient;
  let moduleRef: TestingModule;
  let applications: LicenceApplicationsService;
  let finances: ApplicationFinancesService;
  let amendments: ApplicationClassAmendmentsService;
  let versions: Record<string, string>;
  let nic = 0;

  beforeAll(async () => {
    prisma = createTestPrisma();
    moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    await moduleRef.init();
    applications = moduleRef.get(LicenceApplicationsService);
    finances = moduleRef.get(ApplicationFinancesService);
    amendments = moduleRef.get(ApplicationClassAmendmentsService);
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

  const payment = (amount: string, requestId = crypto.randomUUID()) => ({
    requestId,
    amount,
    method: 'CASH' as const,
  });

  it('never lets concurrent payments exceed the outstanding amount', async () => {
    const s = await school();
    const id = await draft(s, '10000');
    const results = await Promise.allSettled(
      [1, 2, 3].map(() =>
        finances.recordPayment(s.actor, id, payment('10000'), META),
      ),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    for (const r of results.filter((r) => r.status === 'rejected')) {
      expect((r as PromiseRejectedResult).reason).toMatchObject({
        code: expect.stringMatching(
          /PAYMENT_EXCEEDS_OUTSTANDING|CONCURRENT_UPDATE/,
        ),
      });
    }
    const view = await finances.summary(s.actor, id);
    expect(view.summary).toMatchObject({ outstanding: 500_000 });
    // Receipt numbers stay continuous.
    expect(
      (
        await prisma.applicationLedgerEntry.findMany({
          select: { receiptNumber: true },
          orderBy: { sequence: 'asc' },
        })
      ).map((e) => e.receiptNumber),
    ).toEqual(['RCPT-000001', 'RCPT-000002']);
  });

  it('records a retried payment once, even when the retries race', async () => {
    const s = await school();
    const id = await draft(s);
    const body = payment('5000');
    const results = await Promise.allSettled(
      [1, 2, 3].map(() => finances.recordPayment(s.actor, id, body, META)),
    );
    const ids = new Set(
      results
        .filter((r) => r.status === 'fulfilled')
        .map(
          (r) =>
            (r as PromiseFulfilledResult<{ entry?: { id: string } }>).value
              .entry!.id,
        ),
    );
    expect(ids.size).toBe(1);
    expect(await prisma.applicationLedgerEntry.count()).toBe(1);
  });

  it('does not deadlock creating a draft with an advance while payments are recorded in the branch', async () => {
    // Create locks the branch, then takes the receipt counter; a payment
    // takes the counter, then inserts a ledger row referencing the branch.
    const s = await school();
    const existing = await Promise.all([1, 2, 3].map(() => draft(s)));
    const results = await Promise.allSettled([
      ...existing.map((id) =>
        finances.recordPayment(s.actor, id, payment('100'), META),
      ),
      draft(s, '1000'),
      draft(s, '2000'),
      ...existing.map((id) =>
        finances.recordPayment(s.actor, id, payment('100'), META),
      ),
    ]);
    expect(results.filter((r) => r.status === 'rejected')).toEqual([]);
    expect(
      await prisma.applicationLedgerEntry.count({ where: { type: 'PAYMENT' } }),
    ).toBe(8);
  });

  it('creates one draft and one advance when the same create races itself', async () => {
    const s = await school();
    nic += 1;
    const { customer } = await moduleRef.get(CustomersService).create(
      s.actor,
      s.branch,
      {
        lastName: 'Silva',
        otherNames: 'Kamal',
        nameWithInitials: 'K. Silva',
        nicNumber: `19921234${String(nic).padStart(4, '0')}`,
        dateOfBirth: '1992-01-10',
        gender: 'MALE',
        phone: '+94771234567',
        addressLine1: '1 Lake Road',
        city: 'Kandy',
        district: 'KANDY',
      },
      META,
    );
    const body = {
      requestId: crypto.randomUUID(),
      customerId: customer.id,
      applicationTypeId: await applicationTypeId(prisma, 'FIRST_LIGHT_LICENCE'),
      expectedVersionId: versions.FIRST_LIGHT_LICENCE!,
      vehicleClassCodes: ['B'],
      packagePrice: { amount: '25000' },
      advancePayment: { amount: '5000', method: 'CASH' as const },
    };
    const results = await Promise.allSettled(
      [1, 2, 3].map(() => applications.create(s.actor, s.branch, body, META)),
    );
    const ids = new Set(
      results
        .filter((r) => r.status === 'fulfilled')
        .map(
          (r) =>
            (r as PromiseFulfilledResult<{ application: { id: string } }>).value
              .application.id,
        ),
    );
    expect(results.every((r) => r.status === 'fulfilled')).toBe(true);
    expect(ids.size).toBe(1);
    const advances = new Set(
      results.map(
        (r) =>
          (
            r as PromiseFulfilledResult<{
              advancePayment?: { id: string } | null;
            }>
          ).value.advancePayment?.id,
      ),
    );
    expect(advances.size).toBe(1);
    expect([...advances][0]).toEqual(expect.any(String));
    expect(await prisma.licenceApplication.count()).toBe(1);
    expect(await prisma.applicationLedgerEntry.count()).toBe(1);
  });

  it('lets one of two revisions based on the same view win', async () => {
    const s = await school();
    const id = await draft(s);
    const results = await Promise.allSettled(
      ['20000', '22000'].map((amount) =>
        finances.revisePrice(
          s.actor,
          id,
          {
            expectedFinancialSequence: 1,
            amount,
            reasonCode: 'DISCOUNT',
            notes: 'Discount',
          },
          META,
        ),
      ),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(
      await prisma.applicationPackagePriceRevision.count({
        where: { applicationId: id },
      }),
    ).toBe(2);
  });

  it('keeps the history append-only and reversals well-formed in the database', async () => {
    const s = await school();
    const id = await draft(s, '10000');
    const entry = await prisma.applicationLedgerEntry.findFirstOrThrow();
    const revision =
      await prisma.applicationPackagePriceRevision.findFirstOrThrow();

    await expect(
      prisma.applicationLedgerEntry.update({
        where: { id: entry.id },
        data: { amount: '1' },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.applicationLedgerEntry.delete({ where: { id: entry.id } }),
    ).rejects.toThrow();
    await expect(
      prisma.applicationPackagePriceRevision.update({
        where: { id: revision.id },
        data: { agreedAmount: '1' },
      }),
    ).rejects.toThrow();

    const row = {
      tenantId: entry.tenantId,
      applicationId: id,
      branchId: entry.branchId,
      occurredAt: new Date(),
      recordedByTenantUserId: s.actor.id,
      reason: 'x',
    };
    // A partial reversal, a reversal of another application's entry, and a
    // payment without a receipt number are all refused.
    await expect(
      prisma.applicationLedgerEntry.create({
        data: {
          ...row,
          sequence: 90,
          type: 'REVERSAL',
          amount: '1',
          reversesEntryId: entry.id,
        },
      }),
    ).rejects.toThrow();
    const other = await draft(s, '5000');
    const otherEntry = await prisma.applicationLedgerEntry.findFirstOrThrow({
      where: { applicationId: other },
    });
    await expect(
      prisma.applicationLedgerEntry.create({
        data: {
          ...row,
          sequence: 91,
          type: 'REVERSAL',
          amount: otherEntry.amount,
          reversesEntryId: otherEntry.id,
        },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.applicationLedgerEntry.create({
        data: {
          ...row,
          sequence: 92,
          type: 'PAYMENT',
          amount: '1',
          method: 'CASH',
        },
      }),
    ).rejects.toThrow();

    // A reversal of a reversal is refused by the database too.
    const reversed = await finances.reverseEntry(
      s.actor,
      id,
      entry.id,
      { requestId: crypto.randomUUID(), reason: 'Mistake' },
      META,
    );
    await expect(
      prisma.applicationLedgerEntry.create({
        data: {
          ...row,
          sequence: 93,
          type: 'REVERSAL',
          amount: entry.amount,
          reversesEntryId: reversed.entry!.id,
        },
      }),
    ).rejects.toThrow('a reversal cannot be reversed');
  });

  it('rolls back the price, classes and payment together when the audit fails', async () => {
    const s = await school();
    const id = await draft(s, '10000');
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
        failing.get(ApplicationClassAmendmentsService).amend(
          s.actor,
          id,
          {
            expectedFinancialSequence: 2,
            withdraw: ['A'],
            reason: 'Customer request',
            price: { newAmount: '20000' },
          },
          META,
        ),
      ).rejects.toThrow('audit store unavailable');
      await expect(
        failing
          .get(ApplicationFinancesService)
          .recordPayment(s.actor, id, payment('100'), META),
      ).rejects.toThrow('audit store unavailable');
    } finally {
      await failing.close();
    }
    expect(
      await prisma.applicationVehicleClass.count({
        where: { applicationId: id, status: 'ACTIVE' },
      }),
    ).toBe(2);
    expect(await prisma.applicationClassAmendment.count()).toBe(0);
    expect(await prisma.applicationPackagePriceRevision.count()).toBe(1);
    expect(await prisma.applicationLedgerEntry.count()).toBe(1);
    expect(
      (await prisma.licenceApplication.findUniqueOrThrow({ where: { id } }))
        .financialSequence,
    ).toBe(2);

    // The receipt number given back is reused.
    const paid = await finances.recordPayment(
      s.actor,
      id,
      payment('100'),
      META,
    );
    expect(paid.entry!.receiptNumber).toBe('RCPT-000002');
    // And the amendment works once the audit store is back.
    await amendments.amend(
      s.actor,
      id,
      {
        expectedFinancialSequence: 3,
        withdraw: ['A'],
        reason: 'Customer request',
        price: { newAmount: '20000' },
      },
      META,
    );
    expect((await finances.summary(s.actor, id)).summary).toMatchObject({
      agreedPrice: 2_000_000,
      outstanding: 990_000,
    });
  });
});
