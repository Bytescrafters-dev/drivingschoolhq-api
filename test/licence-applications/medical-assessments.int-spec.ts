import { Test, type TestingModule } from '@nestjs/testing';
import { AppModule } from '../../src/app.module.js';
import { CustomersService } from '../../src/customers/customers.service.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import {
  TenantRole,
  TenantUserBranchAccess,
} from '../../src/generated/prisma/enums.js';
import { LicenceApplicationsService } from '../../src/licence-applications/applications/licence-applications.service.js';
import { ApplicationClassAmendmentsService } from '../../src/licence-applications/amendments/application-class-amendments.service.js';
import { MedicalAssessmentsService } from '../../src/licence-applications/medical/medical-assessments.service.js';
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

describe('Medical assessments (real database)', () => {
  let prisma: PrismaClient;
  let moduleRef: TestingModule;
  let applications: LicenceApplicationsService;
  let medical: MedicalAssessmentsService;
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
    medical = moduleRef.get(MedicalAssessmentsService);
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

  const yesterday = () =>
    new Date(
      `${new Date(Date.now() + 5.5 * 3600_000 - 86_400_000)
        .toISOString()
        .slice(0, 10)}T00:00:00.000Z`,
    );

  async function classIds(id: string) {
    const rows = await prisma.applicationVehicleClass.findMany({
      where: { applicationId: id },
      include: { vehicleClass: true },
    });
    return Object.fromEntries(rows.map((r) => [r.vehicleClass.code, r.id]));
  }

  const fitFor = (...ids: string[]) => ({
    assessmentDate: yesterday(),
    classResults: ids.map((applicationVehicleClassId) => ({
      applicationVehicleClassId,
      outcome: 'FIT' as const,
    })),
  });

  const stageProgress = async (id: string) =>
    (
      await prisma.applicationStage.findFirstOrThrow({
        where: { applicationId: id, stageType: 'MEDICAL_ASSESSMENT' },
      })
    ).progressStatus;

  it('freezes recorded results and keeps the medical history append-only', async () => {
    const s = await school();
    const id = await draft(s);
    const c = await classIds(id);
    const overview = await medical.recordCompleted(
      s.actor,
      id,
      crypto.randomUUID(),
      {
        ...fitFor(c.A!),
        classResults: [
          { applicationVehicleClassId: c.A!, outcome: 'FIT_WITH_RESTRICTIONS' },
        ],
        restrictions: [{ restrictionType: 'CORRECTIVE_LENSES_REQUIRED' }],
      },
      META,
    );
    const recorded = overview.assessments[0]!;
    const where = { id: recorded.id };

    await expect(
      prisma.medicalAssessment.update({ where, data: { notes: 'changed' } }),
    ).rejects.toThrow();
    await expect(prisma.medicalAssessment.delete({ where })).rejects.toThrow();
    const result = await prisma.medicalAssessmentClassResult.findFirstOrThrow({
      where: { assessmentId: recorded.id },
    });
    await expect(
      prisma.medicalAssessmentClassResult.update({
        where: { id: result.id },
        data: { outcome: 'FIT' },
      }),
    ).rejects.toThrow();
    const event = await prisma.medicalAssessmentEvent.findFirstOrThrow({
      where: { assessmentId: recorded.id },
    });
    await expect(
      prisma.medicalAssessmentEvent.delete({ where: { id: event.id } }),
    ).rejects.toThrow();
    const base = { tenantId: s.actor.tenantId, applicationId: id };
    // The same class twice on one assessment.
    await expect(
      prisma.medicalAssessmentClassResult.create({
        data: {
          ...base,
          assessmentId: recorded.id,
          applicationVehicleClassId: c.A!,
          outcome: 'FIT',
        },
      }),
    ).rejects.toThrow();
    // A recorded (frozen) assessment never gains another class's result.
    await expect(
      prisma.medicalAssessmentClassResult.create({
        data: {
          ...base,
          assessmentId: recorded.id,
          applicationVehicleClassId: c.B!,
          outcome: 'NOT_FIT',
        },
      }),
    ).rejects.toThrow(/only be added while recording/);
    // A class-specific restriction for a class the assessment didn't cover.
    await expect(
      prisma.medicalAssessmentRestriction.create({
        data: {
          ...base,
          assessmentId: recorded.id,
          applicationVehicleClassId: c.B!,
          restrictionType: 'CORRECTIVE_LENSES_REQUIRED',
        },
      }),
    ).rejects.toThrow();
    // "Other" needs instructions.
    await expect(
      prisma.medicalAssessmentRestriction.create({
        data: { ...base, assessmentId: recorded.id, restrictionType: 'OTHER' },
      }),
    ).rejects.toThrow();
    // A recorded status needs its assessment date.
    await expect(
      prisma.medicalAssessment.create({
        data: {
          ...base,
          status: 'RESULT_RECORDED',
          createdByTenantUserId: s.actor.id,
          resultRecordedAt: new Date(),
          resultRecordedByTenantUserId: s.actor.id,
        },
      }),
    ).rejects.toThrow();
    // A result is corrected at most once.
    await medical.correct(
      s.actor,
      id,
      recorded.id,
      crypto.randomUUID(),
      'Misread',
      fitFor(c.A!),
      META,
    );
    await expect(
      prisma.medicalAssessment.create({
        data: {
          ...base,
          status: 'RESULT_RECORDED',
          assessmentDate: yesterday(),
          createdByTenantUserId: s.actor.id,
          resultRecordedAt: new Date(),
          resultRecordedByTenantUserId: s.actor.id,
          supersedesAssessmentId: recorded.id,
          correctionReason: 'Again',
        },
      }),
    ).rejects.toThrow();

    // Appointments stay editable until final; cancelled ones are frozen.
    const scheduled = await medical.schedule(
      s.actor,
      id,
      crypto.randomUUID(),
      { scheduledAt: new Date('2027-01-10T04:00:00Z') },
      META,
    );
    const appointment = scheduled.assessments.find(
      (a) => a.status === 'SCHEDULED',
    )!;
    await medical.cancel(s.actor, id, appointment.id, 'Not needed', META);
    await expect(
      prisma.medicalAssessment.update({
        where: { id: appointment.id },
        data: { location: 'Elsewhere' },
      }),
    ).rejects.toThrow();
  });

  it('records a result once when submissions race or are retried', async () => {
    const s = await school();
    const id = await draft(s);
    const c = await classIds(id);
    const scheduled = await medical.schedule(
      s.actor,
      id,
      crypto.randomUUID(),
      { scheduledAt: new Date('2027-01-10T04:00:00Z') },
      META,
    );
    const aid = scheduled.assessments[0]!.id;
    const results = await Promise.allSettled([
      medical.recordResult(s.actor, id, aid, fitFor(c.A!, c.B!), META),
      medical.recordResult(s.actor, id, aid, fitFor(c.A!, c.B!), META),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(
      await prisma.medicalAssessmentClassResult.count({
        where: { assessmentId: aid },
      }),
    ).toBe(2);

    const requestId = crypto.randomUUID();
    const retries = await Promise.allSettled([
      medical.recordCompleted(s.actor, id, requestId, fitFor(c.A!), META),
      medical.recordCompleted(s.actor, id, requestId, fitFor(c.A!), META),
    ]);
    expect(retries.every((r) => r.status === 'fulfilled')).toBe(true);
    expect(
      await prisma.medicalAssessment.count({
        where: { clientRequestId: requestId },
      }),
    ).toBe(1);
  });

  it('keeps the stage progress consistent when a class amendment races a result', async () => {
    const s = await school();
    const id = await draft(s);
    const c = await classIds(id);
    const { financialSequence } =
      await prisma.licenceApplication.findUniqueOrThrow({ where: { id } });
    const results = await Promise.allSettled([
      medical.recordCompleted(
        s.actor,
        id,
        crypto.randomUUID(),
        fitFor(c.A!, c.B!),
        META,
      ),
      moduleRef.get(ApplicationClassAmendmentsService).amend(
        s.actor,
        id,
        {
          expectedFinancialSequence: financialSequence,
          add: ['A1'],
          reason: 'Customer request',
          price: { unchanged: true },
        },
        META,
      ),
    ]);
    expect(results.map((r) => r.status)).toEqual(['fulfilled', 'fulfilled']);
    // Whatever the order, A1 is uncovered: never a stale "completed".
    expect(await stageProgress(id)).toBe('IN_PROGRESS');
  });

  it('rolls back a result when the audit write fails', async () => {
    const s = await school();
    const id = await draft(s);
    const c = await classIds(id);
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
          .get(MedicalAssessmentsService)
          .recordCompleted(
            s.actor,
            id,
            crypto.randomUUID(),
            fitFor(c.A!, c.B!),
            META,
          ),
      ).rejects.toThrow('audit store unavailable');
    } finally {
      await failing.close();
    }
    expect(
      await prisma.medicalAssessment.count({ where: { applicationId: id } }),
    ).toBe(0);
    expect(await stageProgress(id)).toBe('PENDING');
  });
});
