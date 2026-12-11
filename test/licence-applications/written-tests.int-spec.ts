import { Test, type TestingModule } from '@nestjs/testing';
import { AppModule } from '../../src/app.module.js';
import { CustomersService } from '../../src/customers/customers.service.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import {
  TenantRole,
  TenantUserBranchAccess,
} from '../../src/generated/prisma/enums.js';
import { LicenceApplicationsService } from '../../src/licence-applications/applications/licence-applications.service.js';
import { TheoryBookingsService } from '../../src/licence-applications/theory-training/theory-bookings.service.js';
import { TheoryClassroomService } from '../../src/licence-applications/theory-training/theory-classroom.service.js';
import { TheorySessionsService } from '../../src/licence-applications/theory-training/theory-sessions.service.js';
import { WrittenTestsService } from '../../src/licence-applications/written-tests/written-tests.service.js';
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

describe('Written tests (real database)', () => {
  let prisma: PrismaClient;
  let moduleRef: TestingModule;
  let applications: LicenceApplicationsService;
  let tests: WrittenTestsService;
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
    tests = moduleRef.get(WrittenTestsService);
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

  async function scheduleToday(
    s: Awaited<ReturnType<typeof school>>,
    id: string,
  ) {
    const r = await tests.readinessAt(s.actor, id, today());
    return tests.schedule(
      s.actor,
      id,
      crypto.randomUUID(),
      {
        scheduledDate: today(),
        acknowledgedWarningCodes: r.warnings
          .filter((w) => w.acknowledgementRequired)
          .map((w) => w.code),
        expectedReadinessFingerprint: r.fingerprint,
      },
      META,
    );
  }

  const sequenceOf = async (id: string) =>
    (await prisma.licenceApplication.findUniqueOrThrow({ where: { id } }))
      .financialSequence;

  it('keeps one open appointment and one fee per failed exam under concurrency', async () => {
    const s = await school();
    const id = await active(s);
    const results = await Promise.allSettled([
      scheduleToday(s, id),
      scheduleToday(s, id),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const { attemptId } = (
      results.find((r) => r.status === 'fulfilled') as PromiseFulfilledResult<{
        attemptId: string;
      }>
    ).value;
    await tests.recordResult(
      s.actor,
      attemptId,
      { result: 'FAILED', actualExamDate: today() },
      META,
    );
    const sequence = await sequenceOf(id);
    const fees = await Promise.allSettled([
      tests.reExaminationFee(
        s.actor,
        attemptId,
        { amount: '500', expectedFinancialSequence: sequence },
        META,
      ),
      tests.reExaminationFee(
        s.actor,
        attemptId,
        { amount: '500', expectedFinancialSequence: sequence },
        META,
      ),
    ]);
    expect(fees.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(
      await prisma.applicationPackagePriceRevision.count({
        where: { writtenTestAttemptId: attemptId },
      }),
    ).toBe(1);
  });

  it('guards attempts and fee links in the database', async () => {
    const s = await school();
    const id = await active(s);
    const { attemptId } = await scheduleToday(s, id);
    const row = await prisma.writtenTestAttempt.findUniqueOrThrow({
      where: { id: attemptId },
    });
    await expect(
      prisma.writtenTestAttempt.delete({ where: { id: attemptId } }),
    ).rejects.toThrow();
    const {
      id: _id,
      createdAt: _c,
      updatedAt: _u,
      clientRequestId: _r,
      ...copy
    } = row;
    // A second unresolved appointment.
    await expect(
      prisma.writtenTestAttempt.create({
        data: { ...copy, appointmentNumber: 2 },
      }),
    ).rejects.toThrow();
    // A result without completion.
    await expect(
      prisma.writtenTestAttempt.update({
        where: { id: attemptId },
        data: { result: 'PASSED' },
      }),
    ).rejects.toThrow();
    // A re-examination fee must name its failed exam.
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
          reasonCode: 'WRITTEN_TEST_REEXAMINATION_FEE',
          notes: 'x',
          agreedByTenantUserId: s.actor.id,
        },
      }),
    ).rejects.toThrow(/package_price_revisions_written_test_chk/);
  });

  it('rolls back a failed result and its fee when the audit write fails', async () => {
    const s = await school();
    const id = await active(s);
    const { attemptId } = await scheduleToday(s, id);
    const sequence = await sequenceOf(id);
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
        failing.get(WrittenTestsService).recordResult(
          s.actor,
          attemptId,
          {
            result: 'FAILED',
            actualExamDate: today(),
            reExaminationFee: {
              amount: '500',
              expectedFinancialSequence: sequence,
            },
          },
          META,
        ),
      ).rejects.toThrow('audit store unavailable');
    } finally {
      await failing.close();
    }
    const attempt = await prisma.writtenTestAttempt.findUniqueOrThrow({
      where: { id: attemptId },
    });
    expect(attempt.status).toBe('SCHEDULED');
    expect(
      await prisma.applicationPackagePriceRevision.count({
        where: { applicationId: id },
      }),
    ).toBe(1);
  });

  it('reopens completed theory training in the same step as a failed result', async () => {
    const s = await school();
    const id = await active(s);
    // Complete theory training first (a SUFFICIENT outcome).
    const start = new Date(Date.now() + 86_400_000);
    const sessionId = await moduleRef.get(TheorySessionsService).create(
      s.actor,
      s.branch,
      {
        scheduledStartAt: start,
        scheduledEndAt: new Date(start.getTime() + 3_600_000),
        trainerTenantUserId: s.actor.id,
      },
      META,
    );
    const participantId = await moduleRef
      .get(TheoryBookingsService)
      .enrol(
        s.actor,
        sessionId,
        { requestId: crypto.randomUUID(), applicationId: id },
        META,
      );
    const classroom = moduleRef.get(TheoryClassroomService);
    await classroom.start(s.actor, sessionId, META);
    await classroom.recordAttendance(
      s.actor,
      participantId,
      'ATTENDED',
      null,
      META,
    );
    await classroom.recordOutcome(
      s.actor,
      participantId,
      'SUFFICIENT',
      'Ready',
      META,
    );

    const { attemptId } = await scheduleToday(s, id);
    const outcome = await tests.recordResult(
      s.actor,
      attemptId,
      {
        result: 'FAILED',
        actualExamDate: today(),
        reopenTheoryTraining: { reason: 'Failed the written test' },
      },
      META,
    );
    expect(outcome.theoryTraining).toBe('REOPENED');
    expect(
      await prisma.theoryTrainingReopening.count({
        where: { applicationId: id },
      }),
    ).toBe(1);
    const stages = await prisma.applicationStage.findMany({
      where: {
        applicationId: id,
        stageType: { in: ['THEORY_TRAINING', 'WRITTEN_TEST'] },
      },
    });
    expect(
      Object.fromEntries(stages.map((st) => [st.stageType, st.progressStatus])),
    ).toEqual({
      THEORY_TRAINING: 'PENDING',
      WRITTEN_TEST: 'IN_PROGRESS',
    });
  });
});
