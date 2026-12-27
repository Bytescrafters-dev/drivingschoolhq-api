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

describe('Theory training (real database)', () => {
  let prisma: PrismaClient;
  let moduleRef: TestingModule;
  let applications: LicenceApplicationsService;
  let sessions: TheorySessionsService;
  let bookings: TheoryBookingsService;
  let classroom: TheoryClassroomService;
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
    sessions = moduleRef.get(TheorySessionsService);
    bookings = moduleRef.get(TheoryBookingsService);
    classroom = moduleRef.get(TheoryClassroomService);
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

  let day = 0;
  /** A future session in the school's main branch (one day apart each). */
  async function session(
    s: Awaited<ReturnType<typeof school>>,
    extra: {
      capacity?: number;
      trainerTenantUserId?: string;
      hours?: [number, number];
    } = {},
  ): Promise<string> {
    day += 1;
    const [from, to] = extra.hours ?? [9, 11];
    const date = `2027-04-${String(day).padStart(2, '0')}`;
    return sessions.create(
      s.actor,
      s.branch,
      {
        scheduledStartAt: new Date(
          `${date}T${String(from).padStart(2, '0')}:00:00+05:30`,
        ),
        scheduledEndAt: new Date(
          `${date}T${String(to).padStart(2, '0')}:00:00+05:30`,
        ),
        capacity: extra.capacity ?? null,
        trainerTenantUserId: extra.trainerTenantUserId ?? null,
      },
      META,
    );
  }

  const enrolInput = (applicationId: string) => ({
    requestId: crypto.randomUUID(),
    applicationId,
  });

  it('serialises the last slot, overlapping bookings and duplicate retries', async () => {
    const s = await school();
    const [a1, a2] = [await draft(s), await draft(s)];
    const full = await session(s, { capacity: 1 });
    const results = await Promise.allSettled([
      bookings.enrol(s.actor, full, enrolInput(a1), META),
      bookings.enrol(s.actor, full, enrolInput(a2), META),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find(
      (r) => r.status === 'rejected',
    ) as PromiseRejectedResult;
    expect(rejected.reason.code).toBe('SESSION_CAPACITY_EXCEEDED');

    // One application, two overlapping sessions at once: one booking.
    day += 1;
    const date = `2027-04-${String(day).padStart(2, '0')}`;
    const make = (from: string, to: string) =>
      sessions.create(
        s.actor,
        s.branch,
        {
          scheduledStartAt: new Date(`${date}T${from}:00+05:30`),
          scheduledEndAt: new Date(`${date}T${to}:00+05:30`),
        },
        META,
      );
    const [x, y] = [await make('09:00', '11:00'), await make('10:00', '12:00')];
    const overlap = await Promise.allSettled([
      bookings.enrol(s.actor, x, enrolInput(a1), META),
      bookings.enrol(s.actor, y, enrolInput(a1), META),
    ]);
    expect(overlap.map((r) => r.status).sort()).toEqual([
      'fulfilled',
      'rejected',
    ]);

    // The same request twice: one booking.
    const requestId = crypto.randomUUID();
    const z = await session(s);
    const retries = await Promise.allSettled([
      bookings.enrol(s.actor, z, { requestId, applicationId: a2 }, META),
      bookings.enrol(s.actor, z, { requestId, applicationId: a2 }, META),
    ]);
    expect(retries.every((r) => r.status === 'fulfilled')).toBe(true);
    expect(
      await prisma.theoryTrainingParticipant.count({ where: { sessionId: z } }),
    ).toBe(1);
  });

  it('never starts on a stale assignment, and never completes with a pending walk-in', async () => {
    const s = await school();
    const other = await createTenantUser(prisma, {
      tenantId: s.actor.tenantId,
      role: TenantRole.INSTRUCTOR,
      branchAccess: TenantUserBranchAccess.ALL,
      email: 'other.trainer@school.lk',
      createdByTenantUserId: s.actor.id,
    });
    const id = await session(s, { trainerTenantUserId: s.actor.id });
    await Promise.allSettled([
      classroom.start(s.actor, id, META),
      sessions.assignTrainer(s.actor, id, other.id, 'Swap', META),
    ]);
    const row = await prisma.theoryTrainingSession.findUniqueOrThrow({
      where: { id },
    });
    // Either it started with its trainer, or it was reassigned and not started.
    if (row.status === 'IN_PROGRESS') {
      expect(row.trainerTenantUserId).toBe(s.actor.id);
      expect(row.startedByTenantUserId).toBe(s.actor.id);
    } else {
      expect(row.status).toBe('SCHEDULED');
      expect(row.trainerTenantUserId).toBe(other.id);
    }

    const running = await session(s, { trainerTenantUserId: s.actor.id });
    if (row.status === 'IN_PROGRESS') {
      await classroom.complete(s.actor, id, true, META);
    }
    await classroom.start(s.actor, running, META);
    const walker = await draft(s);
    await Promise.allSettled([
      classroom.complete(s.actor, running, true, META),
      classroom.walkIn(
        s.actor,
        running,
        { requestId: crypto.randomUUID(), applicationId: walker },
        META,
      ),
    ]);
    const done = await prisma.theoryTrainingSession.findUniqueOrThrow({
      where: { id: running },
    });
    const pending = await prisma.theoryTrainingParticipant.count({
      where: { sessionId: running, attendanceStatus: 'PENDING' },
    });
    expect(done.status === 'COMPLETED' ? pending : 0).toBe(0);
  });

  it('leaves no live booking on an application closed while it was being booked', async () => {
    const s = await school();
    const id = await draft(s);
    const target = await session(s);
    const { financialSequence } =
      await prisma.licenceApplication.findUniqueOrThrow({
        where: { id },
      });
    await Promise.allSettled([
      bookings.enrol(s.actor, target, enrolInput(id), META),
      applications.cancel(
        s.actor,
        id,
        {
          reason: 'Customer withdrew',
          expectedFinancialSequence: financialSequence,
          financialDisposition: 'WAIVE_OUTSTANDING',
          financialReason: 'Written off',
        },
        META,
      ),
    ]);
    const app = await prisma.licenceApplication.findUniqueOrThrow({
      where: { id },
    });
    expect(app.status).toBe('CANCELLED');
    expect(
      await prisma.theoryTrainingParticipant.count({
        where: { applicationId: id, attendanceStatus: 'PENDING' },
      }),
    ).toBe(0);
  });

  it('keeps bookings and sessions in the database, and re-books after a cancellation', async () => {
    const s = await school();
    const id = await draft(s);
    const target = await session(s);
    await bookings.enrol(s.actor, target, enrolInput(id), META);
    const booking = await prisma.theoryTrainingParticipant.findFirstOrThrow({
      where: { sessionId: target },
    });
    await expect(
      prisma.theoryTrainingParticipant.delete({ where: { id: booking.id } }),
    ).rejects.toThrow();
    await expect(
      prisma.theoryTrainingSession.delete({ where: { id: target } }),
    ).rejects.toThrow();
    // A session starts only with its assigned trainer, who can't change then.
    const other = await createTenantUser(prisma, {
      tenantId: s.actor.tenantId,
      role: TenantRole.INSTRUCTOR,
      branchAccess: TenantUserBranchAccess.ALL,
      email: 'second.trainer@school.lk',
      createdByTenantUserId: s.actor.id,
    });
    const guarded = await session(s, { trainerTenantUserId: s.actor.id });
    const startedBy = (userId: string, trainer?: string) =>
      prisma.theoryTrainingSession.update({
        where: { id: guarded },
        data: {
          status: 'IN_PROGRESS',
          actualStartAt: new Date(),
          startedByTenantUserId: userId,
          ...(trainer ? { trainerTenantUserId: trainer } : {}),
        },
      });
    await expect(startedBy(other.id)).rejects.toThrow();
    await expect(startedBy(other.id, other.id)).rejects.toThrow();
    // A second live booking for the same session is refused by the index.
    const {
      id: _id,
      createdAt: _c,
      updatedAt: _u,
      clientRequestId: _r,
      ...copy
    } = booking;
    await expect(
      prisma.theoryTrainingParticipant.create({ data: copy }),
    ).rejects.toThrow();
    // Cancelled, it stays; a new booking is a new row.
    await bookings.cancel(s.actor, booking.id, 'Wrong day', META);
    await expect(
      prisma.theoryTrainingParticipant.update({
        where: { id: booking.id },
        data: { cancellationReason: 'changed' },
      }),
    ).rejects.toThrow();
    await bookings.enrol(s.actor, target, enrolInput(id), META);
    expect(
      await prisma.theoryTrainingParticipant.count({
        where: { sessionId: target },
      }),
    ).toBe(2);
  });

  it('rolls back a booking when the audit write fails', async () => {
    const s = await school();
    const id = await draft(s);
    const target = await session(s);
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
          .get(TheoryBookingsService)
          .enrol(s.actor, target, enrolInput(id), META),
      ).rejects.toThrow('audit store unavailable');
    } finally {
      await failing.close();
    }
    expect(
      await prisma.theoryTrainingParticipant.count({
        where: { applicationId: id },
      }),
    ).toBe(0);
    const stage = await prisma.applicationStage.findFirstOrThrow({
      where: { applicationId: id, stageType: 'THEORY_TRAINING' },
    });
    expect(stage.progressStatus).toBe('PENDING');
  });
});
