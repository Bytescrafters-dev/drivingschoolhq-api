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
import { InMemoryObjectStorage } from '../support/storage-fakes.js';
import { createPlatformAdmin } from '../support/platform-fixtures.js';
import { publishSeededVersions } from '../support/regulatory-fixtures.js';
import {
  createPlanPrice,
  createPricePlan,
} from '../support/tenancy-fixtures.js';

const ADMIN_PASSWORD = 'Fixture-Password-1';
const TEMP = 'Owner-Temp-Pass-1';
const REAL = 'Owner-Real-Pass-1';

const GRADE_C_LICENCE = {
  licenceNumber: 'DS/WP/0042',
  grade: 'A',
  issuedOn: '2026-01-15',
  expiresOn: '2028-01-14',
};

interface School {
  tenantId: string;
  owner: string;
  mainBranchId: string;
}

describe('Theory training sessions (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let adminToken: string;
  let planPriceId: string;
  const objects = new InMemoryObjectStorage();
  const http = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  beforeAll(async () => {
    prisma = createTestPrisma();
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    })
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
    await publishSeededVersions(prisma);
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
    const mainBranchId = me.body.user.defaultBranchId as string;
    await http()
      .post(`/tenant/branches/${mainBranchId}/licence`)
      .set(bearer(owner))
      .send(GRADE_C_LICENCE)
      .expect(201);
    return { tenantId: created.body.id as string, owner, mainBranchId };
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
        fullName: `The ${role}`,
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

  async function branch(s: School, name: string): Promise<string> {
    const id = (
      await http()
        .post('/tenant/branches')
        .set(bearer(s.owner))
        .send({
          name,
          address: '5 Peradeniya Road',
          district: 'KANDY',
          phone: '0812223333',
        })
        .expect(201)
    ).body.id as string;
    await http()
      .post(`/tenant/branches/${id}/licence`)
      .set(bearer(s.owner))
      .send({ ...GRADE_C_LICENCE, licenceNumber: `DS/CP/${name}` })
      .expect(201);
    return id;
  }

  const T = '/tenant/theory-training';
  const at = (day: string, hhmm: string) => `2027-03-${day}T${hhmm}:00+05:30`;
  const createSession = (
    token: string,
    s: School,
    body: object,
    branchId = s.mainBranchId,
  ) =>
    http()
      .post(`${T}/sessions`)
      .set(bearer(token))
      .set('X-Branch-Id', branchId)
      .send({
        scheduledStartAt: at('01', '09:00'),
        scheduledEndAt: at('01', '11:00'),
        ...body,
      });
  const mySessions = async (token: string) =>
    (
      await http()
        .get(`${T}/my-sessions?scope=all`)
        .set(bearer(token))
        .expect(200)
    ).body.items.map((x: { id: string }) => x.id) as string[];
  const assign = (token: string, id: string, body: object) =>
    http()
      .post(`${T}/sessions/${id}/assign-trainer`)
      .set(bearer(token))
      .send(body);
  const userId = async (s: School, role: string) =>
    (
      await prisma.tenantUser.findFirstOrThrow({
        where: {
          tenantId: s.tenantId,
          email: `${role.toLowerCase()}@school.lk`,
        },
      })
    ).id;

  it('creates, edits, reschedules and cancels sessions', async () => {
    const s = await onboard('DS701');
    const desk = await staff('DS701', s, 'FRONT_DESK');
    const instructor = await staff('DS701', s, 'INSTRUCTOR');
    const accountant = await staff('DS701', s, 'ACCOUNTANT');

    const created = (
      await createSession(desk, s, {
        title: 'Road signs',
        capacity: 20,
        language: 'SINHALA',
        location: 'Main classroom',
      }).expect(201)
    ).body;
    expect(created).toMatchObject({
      status: 'SCHEDULED',
      title: 'Road signs',
      trainer: null,
      capacity: 20,
      language: 'SINHALA',
      scheduledStartAt: '2027-03-01T03:30:00.000Z',
      counts: { enrolled: 0, attended: 0, pendingFeedback: 0 },
      isOverdue: false,
      isFull: false,
      createdBy: { fullName: 'The FRONT_DESK' },
    });
    const id = created.id as string;

    for (const [body, code] of [
      [
        { scheduledStartAt: '2026-01-01T09:00:00+05:30' },
        'SESSION_START_IN_PAST',
      ],
      [{ scheduledEndAt: at('01', '09:00') }, 'SESSION_TIMES_INVALID'],
      [{ capacity: 0 }, 'VALIDATION_FAILED'],
      [{ language: 'FRENCH' }, 'VALIDATION_FAILED'],
    ] as const) {
      await createSession(desk, s, body)
        .expect(400)
        .expect(({ body: e }) => expect(e.code).toBe(code));
    }
    await createSession(instructor, s, {}).expect(403);
    await http()
      .get(`${T}/sessions`)
      .set(bearer(accountant))
      .set('X-Branch-Id', s.mainBranchId)
      .expect(403);

    await http()
      .patch(`${T}/sessions/${id}`)
      .set(bearer(desk))
      .send({ title: 'Road signs and rules', notes: 'Bring the handbook' })
      .expect(200);
    const moved = (
      await http()
        .patch(`${T}/sessions/${id}`)
        .set(bearer(desk))
        .send({
          scheduledStartAt: at('02', '14:00'),
          scheduledEndAt: at('02', '16:00'),
        })
        .expect(200)
    ).body;
    expect(moved).toMatchObject({
      title: 'Road signs and rules',
      notes: 'Bring the handbook',
      scheduledStartAt: '2027-03-02T08:30:00.000Z',
    });

    const list = (
      await http()
        .get(`${T}/sessions?trainer=unassigned&status=SCHEDULED&overdue=false`)
        .set(bearer(desk))
        .set('X-Branch-Id', s.mainBranchId)
        .expect(200)
    ).body;
    expect(list).toMatchObject({ total: 1, items: [{ id }] });

    await http()
      .post(`${T}/sessions/${id}/cancel`)
      .set(bearer(desk))
      .send({ reason: ' ' })
      .expect(400);
    const cancelled = (
      await http()
        .post(`${T}/sessions/${id}/cancel`)
        .set(bearer(desk))
        .send({ reason: 'Trainer on leave' })
        .expect(200)
    ).body;
    expect(cancelled).toMatchObject({
      status: 'CANCELLED',
      cancellation: {
        reason: 'Trainer on leave',
        by: { fullName: 'The FRONT_DESK' },
      },
    });
    await http()
      .patch(`${T}/sessions/${id}`)
      .set(bearer(desk))
      .send({ title: 'x' })
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe('SESSION_NOT_SCHEDULED'));

    const audits = await prisma.tenantAuditLog.findMany({
      where: { targetId: id },
      orderBy: { createdAt: 'asc' },
    });
    expect(audits.map((a) => a.action)).toEqual([
      'THEORY_SESSION_CREATED',
      'THEORY_SESSION_UPDATED',
      'THEORY_SESSION_RESCHEDULED',
      'THEORY_SESSION_CANCELLED',
    ]);
  });

  it('assigns eligible trainers while scheduled, never double-booking them', async () => {
    const s = await onboard('DS702');
    const instructor = await staff('DS702', s, 'INSTRUCTOR');
    await staff('DS702', s, 'ACCOUNTANT');
    const desk = await staff('DS702', s, 'FRONT_DESK');
    const kandy = await branch(s, 'Kandy');
    await http()
      .post('/tenant/staff')
      .set(bearer(s.owner))
      .send({
        fullName: 'Kandy desk',
        temporaryPassword: TEMP,
        email: 'kandy.desk@school.lk',
        role: 'FRONT_DESK',
        branchAccess: 'SELECTED',
        branchIds: [kandy],
        defaultBranchId: kandy,
      })
      .expect(201);
    const [instructorId, deskId, accountantId] = [
      await userId(s, 'INSTRUCTOR'),
      await userId(s, 'FRONT_DESK'),
      await userId(s, 'ACCOUNTANT'),
    ];
    const kandyDeskId = (
      await prisma.tenantUser.findFirstOrThrow({
        where: { email: 'kandy.desk@school.lk' },
      })
    ).id;

    // Eligible: active staff who may train in this branch (no instructor
    // profile needed); never accountants or other branches' staff.
    const trainers = (
      await http()
        .get(`${T}/eligible-trainers`)
        .set(bearer(s.owner))
        .set('X-Branch-Id', s.mainBranchId)
        .expect(200)
    ).body.items.map((t: { id: string }) => t.id);
    expect(trainers).toEqual(expect.arrayContaining([instructorId, deskId]));
    expect(trainers).not.toContain(accountantId);
    expect(trainers).not.toContain(kandyDeskId);

    const first = (
      await createSession(s.owner, s, {
        trainerTenantUserId: instructorId,
      }).expect(201)
    ).body;
    expect(first.trainer).toEqual({
      id: instructorId,
      fullName: 'The INSTRUCTOR',
    });
    expect(await mySessions(instructor)).toEqual([first.id]);
    await http()
      .get(`${T}/sessions/${first.id}`)
      .set(bearer(instructor))
      .expect(200);

    for (const id of [accountantId, kandyDeskId]) {
      await createSession(s.owner, s, {
        scheduledStartAt: at('05', '09:00'),
        scheduledEndAt: at('05', '10:00'),
        trainerTenantUserId: id,
      })
        .expect(409)
        .expect(({ body }) => expect(body.code).toBe('TRAINER_NOT_ELIGIBLE'));
    }

    // Overlap is refused (in any branch); adjacent is fine.
    await createSession(s.owner, s, {
      scheduledStartAt: at('01', '10:00'),
      scheduledEndAt: at('01', '12:00'),
      trainerTenantUserId: instructorId,
    })
      .expect(409)
      .expect(({ body }) =>
        expect(body.code).toBe('TRAINER_SCHEDULE_CONFLICT'),
      );
    const kandySession = (
      await createSession(
        s.owner,
        s,
        {
          scheduledStartAt: at('01', '10:30'),
          scheduledEndAt: at('01', '11:30'),
        },
        kandy,
      ).expect(201)
    ).body;
    const second = (
      await createSession(s.owner, s, {
        title: 'Adjacent',
        scheduledStartAt: at('01', '11:00'),
        scheduledEndAt: at('01', '12:00'),
        trainerTenantUserId: instructorId,
      }).expect(201)
    ).body;
    // Rescheduling into an overlap fails with nothing changed.
    await http()
      .patch(`${T}/sessions/${second.id}`)
      .set(bearer(s.owner))
      .send({ title: 'Moved', scheduledStartAt: at('01', '10:00') })
      .expect(409)
      .expect(({ body }) =>
        expect(body.code).toBe('TRAINER_SCHEDULE_CONFLICT'),
      );
    const unchanged = (
      await http()
        .get(`${T}/sessions/${second.id}`)
        .set(bearer(s.owner))
        .expect(200)
    ).body;
    expect(unchanged.title).toBe('Adjacent');

    // Replacing needs a reason; the old trainer loses the session at once.
    await assign(s.owner, first.id, { trainerTenantUserId: deskId })
      .expect(400)
      .expect(({ body }) => expect(body.code).toBe('REASON_REQUIRED'));
    await assign(s.owner, first.id, {
      trainerTenantUserId: deskId,
      reason: 'Instructor on leave',
    }).expect(200);
    expect(await mySessions(instructor)).toEqual([second.id]);
    expect(await mySessions(desk)).toEqual([first.id]);
    await http()
      .get(`${T}/sessions/${first.id}`)
      .set(bearer(instructor))
      .expect(404);
    // Another branch's trainer is refused, even for that branch's admin.
    await assign(s.owner, kandySession.id, {
      trainerTenantUserId: kandyDeskId,
    }).expect(200);
    await assign(s.owner, first.id, { trainerTenantUserId: null })
      .expect(400)
      .expect(({ body }) => expect(body.code).toBe('REASON_REQUIRED'));
    await assign(s.owner, first.id, {
      trainerTenantUserId: null,
      reason: 'Not decided',
    }).expect(200);

    // Assignment is locked once the session has started.
    await prisma.theoryTrainingSession.update({
      where: { id: second.id },
      data: {
        status: 'IN_PROGRESS',
        actualStartAt: new Date(),
        startedByTenantUserId: instructorId,
      },
    });
    await assign(s.owner, second.id, {
      trainerTenantUserId: deskId,
      reason: 'Swap',
    })
      .expect(409)
      .expect(({ body }) =>
        expect(body.code).toBe('TRAINER_ASSIGNMENT_LOCKED'),
      );
    await expect(
      prisma.theoryTrainingSession.update({
        where: { id: second.id },
        data: { trainerTenantUserId: deskId },
      }),
    ).rejects.toThrow();

    const audits = await prisma.tenantAuditLog.findMany({
      where: { targetId: first.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(audits.map((a) => a.action)).toEqual([
      'THEORY_SESSION_CREATED',
      'THEORY_SESSION_TRAINER_REASSIGNED',
      'THEORY_SESSION_TRAINER_UNASSIGNED',
    ]);
  });

  it('keeps sessions inside their school and branch', async () => {
    const s = await onboard('DS703');
    const other = await onboard('DS704');
    const kandy = await branch(s, 'Kandy');
    await http()
      .post('/tenant/staff')
      .set(bearer(s.owner))
      .send({
        fullName: 'Kandy desk',
        temporaryPassword: TEMP,
        email: 'kandy.desk@school.lk',
        role: 'FRONT_DESK',
        branchAccess: 'SELECTED',
        branchIds: [kandy],
        defaultBranchId: kandy,
      })
      .expect(201);
    const kandyDesk = await firstLogin('DS703', 'kandy.desk@school.lk');
    const session = (await createSession(s.owner, s, {}).expect(201)).body;
    for (const token of [other.owner, kandyDesk]) {
      await http()
        .get(`${T}/sessions/${session.id}`)
        .set(bearer(token))
        .expect(404)
        .expect(({ body }) =>
          expect(body.code).toBe('THEORY_SESSION_NOT_FOUND'),
        );
      await http()
        .patch(`${T}/sessions/${session.id}`)
        .set(bearer(token))
        .send({ title: 'x' })
        .expect(404);
    }
    expect(
      (
        await http()
          .get(`${T}/sessions`)
          .set(bearer(kandyDesk))
          .set('X-Branch-Id', kandy)
          .expect(200)
      ).body.total,
    ).toBe(0);
    await http()
      .post(`/platform/tenants/${s.tenantId}/suspend`)
      .set(bearer(adminToken))
      .send({ reason: 'COMPLIANCE' })
      .expect(200);
    await createSession(s.owner, s, {})
      .expect(403)
      .expect(({ body }) => expect(body.code).toBe('TENANT_SUSPENDED'));
  });
});
