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
import {
  applicationTypeId,
  publishSeededVersions,
} from '../support/regulatory-fixtures.js';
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

const person = (nicNumber: string, lastName = 'Perera') => ({
  lastName,
  otherNames: 'Nimal Kumara',
  nameWithInitials: `N. K. ${lastName}`,
  nicNumber,
  dateOfBirth: '1991-08-21',
  gender: 'MALE',
  phone: '0771234567',
  addressLine1: '12 Temple Road',
  city: 'Kandy',
  district: 'KANDY',
});

interface School {
  tenantId: string;
  owner: string;
  mainBranchId: string;
}

describe('Theory training classes (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let adminToken: string;
  let planPriceId: string;
  let versions: Record<string, string>;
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
    versions = await publishSeededVersions(prisma);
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

  async function customer(
    s: School,
    nic: string,
    extra: object = {},
  ): Promise<string> {
    return (
      await http()
        .post('/tenant/customers')
        .set(bearer(s.owner))
        .set('X-Branch-Id', s.mainBranchId)
        .send({ ...person(nic, `P${nic.slice(-3)}`), heightCm: 172, ...extra })
        .expect(201)
    ).body.customer.id as string;
  }

  const base = (id: string) => `/tenant/licence-applications/${id}`;

  async function open(
    s: School,
    customerId: string,
    options: {
      branchId?: string;
      free?: boolean;
      classes?: string[];
      type?: string;
      existingLicence?: object;
    } = {},
  ) {
    const type = options.type ?? 'FIRST_LIGHT_LICENCE';
    const body = {
      requestId: crypto.randomUUID(),
      customerId,
      applicationTypeId: await applicationTypeId(prisma, type),
      expectedVersionId: versions[type],
      vehicleClassCodes: options.classes ?? ['A', 'B'],
      ...(options.existingLicence
        ? { existingLicence: options.existingLicence }
        : {}),
      packagePrice: options.free
        ? { amount: '0', notes: 'Scholarship' }
        : { amount: '25000' },
    };
    return (
      await http()
        .post('/tenant/licence-applications')
        .set(bearer(s.owner))
        .set('X-Branch-Id', options.branchId ?? s.mainBranchId)
        .send(body)
        .expect(201)
    ).body.application as {
      id: string;
      applicationNumber: string;
      vehicleClasses: { id: string; vehicleClass: { code: string } }[];
      scanIdentifier: string;
    };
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

  type App = Awaited<ReturnType<typeof open>>;
  const enrol = (
    token: string,
    sessionId: string,
    applicationId: string,
    extra: object = {},
  ) =>
    http()
      .post(`${T}/sessions/${sessionId}/participants`)
      .set(bearer(token))
      .send({ requestId: crypto.randomUUID(), applicationId, ...extra });
  const detail = async (token: string, id: string) =>
    (await http().get(`${T}/sessions/${id}`).set(bearer(token)).expect(200))
      .body;
  const theoryOf = async (token: string, app: App) =>
    (
      await http()
        .get(`${base(app.id)}/theory-training`)
        .set(bearer(token))
        .expect(200)
    ).body;
  const stageProgress = async (token: string, app: App) =>
    (
      await http()
        .get(`${base(app.id)}/stages`)
        .set(bearer(token))
        .expect(200)
    ).body.items.find(
      (x: { stageType: string }) => x.stageType === 'THEORY_TRAINING',
    );
  const bookingOf = (
    session: { participants: { id: string; application: { id: string } }[] },
    app: App,
  ) =>
    session.participants.find(
      (p) =>
        p.application.id === app.id &&
        (p as { attendanceStatus?: string }).attendanceStatus !== 'CANCELLED',
    )!;
  const scan = (token: string, sessionId: string, app: App | string) =>
    http()
      .post(`${T}/sessions/${sessionId}/scan`)
      .set(bearer(token))
      .send({
        code: typeof app === 'string' ? app : `DSHQ1:${app.scanIdentifier}`,
      });

  it('books applications from both entry points with soft capacity, overlap and reschedule rules', async () => {
    const s = await onboard('DS711');
    const desk = await staff('DS711', s, 'FRONT_DESK');
    const [a1, a2, a3, a4] = [
      await open(s, await customer(s, '199112346101')),
      await open(s, await customer(s, '199112346102')),
      await open(s, await customer(s, '199112346103'), { free: true }),
      await open(s, await customer(s, '199112346104')),
    ];
    const s1 = (await createSession(desk, s, { capacity: 1 }).expect(201)).body;

    // From the application: the upcoming-session dropdown, then schedule.
    const options = (
      await http()
        .get(`${base(a1.id)}/theory-training/available-sessions`)
        .set(bearer(desk))
        .expect(200)
    ).body.items;
    expect(options).toMatchObject([
      { id: s1.id, isFull: false, trainer: null },
    ]);
    const requestId = crypto.randomUUID();
    const scheduled = (
      await http()
        .post(`${base(a1.id)}/theory-training/schedule`)
        .set(bearer(desk))
        .send({ requestId, sessionId: s1.id })
        .expect(201)
    ).body;
    expect(scheduled.summary).toMatchObject({
      applicability: 'OPTIONAL',
      summaryCode: 'SCHEDULED',
      progressStatus: 'IN_PROGRESS',
      nextSession: { id: s1.id },
    });
    expect((await stageProgress(desk, a1)).progressStatus).toBe('IN_PROGRESS');
    // A retry books nothing new.
    await http()
      .post(`${base(a1.id)}/theory-training/schedule`)
      .set(bearer(desk))
      .send({ requestId, sessionId: s1.id })
      .expect(201);
    expect((await detail(desk, s1.id)).counts.enrolled).toBe(1);

    // Full: allowed only with an acknowledgement, which is audited.
    const full = await enrol(desk, s1.id, a2.id).expect(409);
    expect(full.body).toMatchObject({
      code: 'SESSION_CAPACITY_EXCEEDED',
      details: {
        capacity: 1,
        currentParticipants: 1,
        resultingParticipants: 2,
        acknowledgementRequired: true,
      },
    });
    const over = (
      await enrol(desk, s1.id, a2.id, {
        acknowledgeCapacityExceeded: true,
      }).expect(201)
    ).body;
    expect(over).toMatchObject({
      isOverCapacity: true,
      counts: { enrolled: 2 },
    });
    const override = await prisma.tenantAuditLog.findFirstOrThrow({
      where: {
        targetId: s1.id,
        action: 'THEORY_CAPACITY_OVERRIDE_ACKNOWLEDGED',
      },
    });
    expect(override.metadata).toMatchObject({
      capacity: 1,
      before: 1,
      after: 2,
    });

    // Duplicates and overlaps are refused; adjacent sessions are fine.
    await enrol(desk, s1.id, a1.id, { acknowledgeCapacityExceeded: true })
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe('DUPLICATE_ENROLMENT'));
    const s2 = (
      await createSession(desk, s, {
        scheduledStartAt: at('01', '10:00'),
        scheduledEndAt: at('01', '12:00'),
      }).expect(201)
    ).body;
    const s3 = (
      await createSession(desk, s, {
        scheduledStartAt: at('01', '11:00'),
        scheduledEndAt: at('01', '12:00'),
      }).expect(201)
    ).body;
    await enrol(desk, s2.id, a1.id)
      .expect(409)
      .expect(({ body }) =>
        expect(body.code).toBe('APPLICATION_SCHEDULE_CONFLICT'),
      );
    await enrol(desk, s3.id, a1.id).expect(201);

    // Reschedule: the target is checked first; a failure keeps the original.
    const a1InS3 = bookingOf(await detail(desk, s3.id), a1);
    await http()
      .post(`${T}/participants/${a1InS3.id}/reschedule`)
      .set(bearer(desk))
      .send({ targetSessionId: s2.id, reason: 'Customer asked' })
      .expect(409)
      .expect(({ body }) =>
        expect(body.code).toBe('APPLICATION_SCHEDULE_CONFLICT'),
      );
    expect(bookingOf(await detail(desk, s3.id), a1)).toMatchObject({
      attendanceStatus: 'PENDING',
    });
    const a2InS1 = bookingOf(await detail(desk, s1.id), a2);
    const moved = (
      await http()
        .post(`${T}/participants/${a2InS1.id}/reschedule`)
        .set(bearer(desk))
        .send({ targetSessionId: s2.id, reason: 'Customer asked' })
        .expect(201)
    ).body;
    expect(bookingOf(moved, a2)).toMatchObject({
      attendanceStatus: 'PENDING',
      rescheduledFromParticipantId: a2InS1.id,
    });
    const s1Roster = (await detail(desk, s1.id)).participants;
    expect(
      s1Roster.find((p: { id: string }) => p.id === a2InS1.id),
    ).toMatchObject({
      attendanceStatus: 'CANCELLED',
      cancellation: { reason: 'Customer asked' },
    });

    // Bulk is all-or-nothing.
    await http()
      .post(`${base(a3.id)}/cancel`)
      .set(bearer(s.owner))
      .send({ reason: 'Moved away' })
      .expect(200);
    const bulk = await http()
      .post(`${T}/sessions/${s3.id}/participants/bulk`)
      .set(bearer(desk))
      .send({ applicationIds: [a3.id, a4.id] })
      .expect(409);
    expect(bulk.body).toMatchObject({
      code: 'BULK_ENROLMENT_FAILED',
      details: {
        errors: [{ applicationId: a3.id, code: 'APPLICATION_NOT_OPEN' }],
      },
    });
    expect((await detail(desk, s3.id)).counts.enrolled).toBe(1);

    // On-hold applications train; exempt ones can't book.
    await prisma.licenceApplication.update({
      where: { id: a4.id },
      data: {
        status: 'ON_HOLD',
        activatedAt: new Date(),
        heldAt: new Date(),
        holdReason: 'Travelling',
      },
    });
    await enrol(desk, s3.id, a4.id).expect(201);
    const exempt = await open(s, await customer(s, '199112346105'), {
      type: 'EXTEND_LIGHT_CLASS',
      classes: ['A'],
      existingLicence: { classes: [{ vehicleClassCode: 'B' }] },
    });
    await enrol(desk, s3.id, exempt.id)
      .expect(409)
      .expect(({ body }) =>
        expect(body.code).toBe('THEORY_TRAINING_NOT_APPLICABLE'),
      );

    // Cancelling a booking needs a reason; cancelling the session cancels
    // what's left, keeping the history.
    await http()
      .post(`${T}/participants/${a1InS3.id}/cancel`)
      .set(bearer(desk))
      .send({ reason: ' ' })
      .expect(400);
    await http()
      .post(`${T}/sessions/${s3.id}/cancel`)
      .set(bearer(desk))
      .send({ reason: 'Room unavailable' })
      .expect(200);
    const after = (await detail(desk, s3.id)).participants;
    expect(
      after.map((p: { attendanceStatus: string }) => p.attendanceStatus),
    ).toEqual(['CANCELLED', 'CANCELLED']);
    expect((await theoryOf(desk, a4)).summary).toMatchObject({
      progressStatus: 'PENDING',
      summaryCode: 'NOT_SCHEDULED',
      counts: { cancelled: 1 },
    });
  });

  it('runs a class: only the assigned trainer starts and completes it; QR and manual attendance', async () => {
    const s = await onboard('DS712');
    const other = await onboard('DS719');
    const desk = await staff('DS712', s, 'FRONT_DESK');
    const instructor = await staff('DS712', s, 'INSTRUCTOR');
    const instructorId = await userId(s, 'INSTRUCTOR');
    const apps = [
      await open(s, await customer(s, '199112346201')),
      await open(s, await customer(s, '199112346202')),
      await open(s, await customer(s, '199112346203')),
      await open(s, await customer(s, '199112346204')),
    ];
    const [a1, a2, a3, a4] = apps;
    const foreign = await open(other, await customer(other, '199112346205'));
    const session = (
      await createSession(desk, s, {
        trainerTenantUserId: instructorId,
      }).expect(201)
    ).body;
    const unassigned = (
      await createSession(desk, s, {
        scheduledStartAt: at('03', '09:00'),
        scheduledEndAt: at('03', '10:00'),
      }).expect(201)
    ).body;
    for (const a of [a1, a2, a3])
      await enrol(desk, session.id, a!.id).expect(201);
    const start = (token: string, id = session.id) =>
      http().post(`${T}/sessions/${id}/start`).set(bearer(token));
    const complete = (token: string, body: object = {}) =>
      http()
        .post(`${T}/sessions/${session.id}/complete`)
        .set(bearer(token))
        .send(body);

    // Only the assigned trainer; no bypass for owners or front desk.
    for (const token of [s.owner, desk]) {
      await start(token)
        .expect(403)
        .expect(({ body }) => expect(body.code).toBe('ASSIGNED_TRAINER_ONLY'));
    }
    await start(s.owner, unassigned.id)
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe('TRAINER_REQUIRED'));
    const started = (await start(instructor).expect(200)).body;
    expect(started).toMatchObject({
      status: 'IN_PROGRESS',
      startedBy: { id: instructorId },
      capabilities: { canComplete: true, canRecordAttendance: true },
    });
    expect((await start(instructor).expect(200)).body.actualStartAt).toBe(
      started.actualStartAt,
    );
    await assign(s.owner, session.id, {
      trainerTenantUserId: null,
      reason: 'x',
    })
      .expect(409)
      .expect(({ body }) =>
        expect(body.code).toBe('TRAINER_ASSIGNMENT_LOCKED'),
      );
    expect((await detail(desk, session.id)).capabilities).toMatchObject({
      canStart: false,
      canComplete: false,
      canRecordAttendance: true,
    });

    // QR: present, then idempotent; unknown, foreign or junk codes disclose nothing.
    const first = (await scan(instructor, session.id, a1!).expect(200)).body;
    expect(first).toMatchObject({
      result: 'ATTENDED',
      participant: { attendanceStatus: 'ATTENDED', attendanceSource: 'QR' },
      application: { id: a1!.id, applicationNumber: a1!.applicationNumber },
    });
    expect(Object.keys(first.application).sort()).toEqual([
      'applicationNumber',
      'id',
      'nameWithInitials',
      'status',
    ]);
    const again = (await scan(instructor, session.id, a1!).expect(200)).body;
    expect(again).toMatchObject({
      result: 'ALREADY_ATTENDED',
      participant: { attendedAt: first.participant.attendedAt },
    });
    await scan(instructor, session.id, foreign).expect(404);
    await scan(instructor, session.id, crypto.randomUUID()).expect(404);
    await scan(instructor, session.id, 'hello')
      .expect(400)
      .expect(({ body }) => expect(body.code).toBe('SCAN_CODE_INVALID'));

    // Not booked: never auto-enrolled; front desk may add a walk-in.
    expect(
      (await scan(instructor, session.id, a4!).expect(200)).body,
    ).toMatchObject({
      result: 'NOT_ENROLLED',
      participant: null,
      canWalkIn: false,
      walkInBlocker: 'TENANT_PERMISSION_DENIED',
    });
    expect((await scan(desk, session.id, a4!).expect(200)).body).toMatchObject({
      result: 'NOT_ENROLLED',
      canWalkIn: true,
    });
    const walkIn = (code?: string) =>
      http()
        .post(`${T}/sessions/${session.id}/walk-in`)
        .set(bearer(code ? desk : instructor))
        .send({
          requestId: crypto.randomUUID(),
          ...(code ? { code } : { applicationId: a4!.id }),
          markAttended: true,
        });
    await walkIn().expect(403);
    const walked = (await walkIn(`DSHQ1:${a4!.scanIdentifier}`).expect(201))
      .body;
    expect(bookingOf(walked, a4!)).toMatchObject({
      walkIn: true,
      attendanceStatus: 'ATTENDED',
    });

    // Manual absence; a later scan doesn't reverse it.
    await http()
      .post(`${T}/participants/${bookingOf(walked, a2!).id}/attendance`)
      .set(bearer(desk))
      .send({ status: 'ABSENT', absenceNotes: 'Called in sick' })
      .expect(200);
    expect(
      (await scan(instructor, session.id, a2!).expect(200)).body.result,
    ).toBe('MARKED_ABSENT');

    // Completion: trainer only; pending attendance must be resolved explicitly.
    await complete(desk).expect(403);
    const pending = await complete(instructor).expect(409);
    expect(pending.body).toMatchObject({
      code: 'PENDING_ATTENDANCE',
      details: { count: 1, participantIds: [bookingOf(walked, a3!).id] },
    });
    const done = (
      await complete(instructor, { markRemainingAbsent: true }).expect(200)
    ).body;
    expect(done).toMatchObject({
      status: 'COMPLETED',
      completedBy: { id: instructorId },
      counts: { attended: 2, absent: 2, pendingFeedback: 2 },
    });
    expect((await complete(instructor).expect(200)).body.actualEndAt).toBe(
      done.actualEndAt,
    );

    // Outcomes after the class, with feedback; only for attendees.
    const outcome = (participantId: string, body: object, token = instructor) =>
      http()
        .post(`${T}/participants/${participantId}/outcome`)
        .set(bearer(token))
        .send(body);
    const p1 = bookingOf(done, a1!).id;
    await outcome(p1, { outcome: 'SUFFICIENT', feedback: ' ' })
      .expect(400)
      .expect(({ body }) =>
        expect(body.code).toMatch(/FEEDBACK_REQUIRED|VALIDATION_FAILED/),
      );
    await outcome(p1, {
      outcome: 'SUFFICIENT',
      feedback: 'Knows the road signs well',
    }).expect(200);
    await outcome(p1, { outcome: 'MORE_TRAINING_REQUIRED', feedback: 'x' })
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe('OUTCOME_ALREADY_RECORDED'));
    await outcome(bookingOf(done, a2!).id, {
      outcome: 'SUFFICIENT',
      feedback: 'x',
    })
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe('PARTICIPANT_NOT_ATTENDED'));
    await outcome(
      bookingOf(done, a4!).id,
      { outcome: 'MORE_TRAINING_REQUIRED', feedback: 'Revise right of way' },
      desk,
    ).expect(200);

    expect((await theoryOf(desk, a1!)).summary).toMatchObject({
      summaryCode: 'COMPLETED',
      progressStatus: 'COMPLETED',
      currentCycleOutcome: 'SUFFICIENT',
    });
    expect((await stageProgress(instructor, a1!)).theory).toMatchObject({
      progressStatus: 'COMPLETED',
    });
    expect((await theoryOf(desk, a4!)).summary).toMatchObject({
      summaryCode: 'FURTHER_TRAINING_REQUIRED',
      needsFurtherTraining: true,
    });

    // The roster shows no identity numbers.
    expect(
      JSON.stringify((await detail(instructor, session.id)).participants),
    ).not.toContain('199112346201');

    const followUps = (
      await http()
        .get(`${T}/follow-ups`)
        .set(bearer(desk))
        .set('X-Branch-Id', s.mainBranchId)
        .expect(200)
    ).body;
    expect(followUps.furtherTraining.map((x: { id: string }) => x.id)).toEqual([
      a4!.id,
    ]);
    expect(
      followUps.needsRescheduling.map((x: { id: string }) => x.id).sort(),
    ).toEqual([a2!.id, a3!.id].sort());
    expect(followUps.pendingFeedback).toEqual([]);
    expect(
      followUps.unassignedUpcoming.map((x: { id: string }) => x.id),
    ).toEqual([unassigned.id]);
    const completedAudit = await prisma.tenantAuditLog.findMany({
      where: { targetId: a1!.id, action: 'THEORY_TRAINING_COMPLETED' },
    });
    expect(completedAudit).toHaveLength(1);
  });

  it('reopens, corrects and closes theory training without losing history', async () => {
    const s = await onboard('DS713');
    const desk = await staff('DS713', s, 'FRONT_DESK');
    const ownerId = (
      await prisma.tenantUser.findFirstOrThrow({
        where: { tenantId: s.tenantId, role: 'OWNER' },
      })
    ).id;
    const [a1, a2, a3] = [
      await open(s, await customer(s, '199112346301')),
      await open(s, await customer(s, '199112346302')),
      await open(s, await customer(s, '199112346303')),
    ];
    const session = async (day: string) =>
      (
        await createSession(desk, s, {
          scheduledStartAt: at(day, '09:00'),
          scheduledEndAt: at(day, '10:00'),
          trainerTenantUserId: ownerId,
        }).expect(201)
      ).body;
    const run = async (
      sessionId: string,
      apps: App[],
      outcomes: [App, string][],
    ) => {
      for (const a of apps) await enrol(desk, sessionId, a.id).expect(201);
      await http()
        .post(`${T}/sessions/${sessionId}/start`)
        .set(bearer(s.owner))
        .expect(200);
      for (const a of apps) await scan(s.owner, sessionId, a).expect(200);
      const d = await detail(s.owner, sessionId);
      for (const [a, o] of outcomes) {
        await http()
          .post(`${T}/participants/${bookingOf(d, a).id}/outcome`)
          .set(bearer(s.owner))
          .send({ outcome: o, feedback: `Feedback for ${a.applicationNumber}` })
          .expect(200);
      }
      await http()
        .post(`${T}/sessions/${sessionId}/complete`)
        .set(bearer(s.owner))
        .send({})
        .expect(200);
      return detail(s.owner, sessionId);
    };

    // A booking made before completion is kept (and carried over on reopen).
    const s4 = await session('04');
    await enrol(desk, s4.id, a1.id).expect(201);
    const s1 = await session('01');
    const d1 = await run(s1.id, [a1], [[a1, 'SUFFICIENT']]);
    expect((await theoryOf(desk, a1)).summary.progressStatus).toBe('COMPLETED');

    // Completed: further training only after an explicit reopening.
    const s2 = await session('02');
    await enrol(desk, s2.id, a1.id)
      .expect(409)
      .expect(({ body }) =>
        expect(body.code).toBe('THEORY_TRAINING_ALREADY_COMPLETED'),
      );
    await http()
      .post(`${base(a2.id)}/theory-training/reopen`)
      .set(bearer(desk))
      .send({ reason: 'x' })
      .expect(409)
      .expect(({ body }) =>
        expect(body.code).toBe('THEORY_TRAINING_NOT_COMPLETED'),
      );
    const reopened = (
      await http()
        .post(`${base(a1.id)}/theory-training/reopen`)
        .set(bearer(desk))
        .send({ reason: 'Failed the written test' })
        .expect(200)
    ).body;
    expect(reopened.summary).toMatchObject({
      currentCycle: 2,
      progressStatus: 'IN_PROGRESS',
      summaryCode: 'SCHEDULED',
      currentCycleOutcome: null,
      nextSession: { id: s4.id },
    });
    // Correcting the old cycle's outcome doesn't touch the new cycle.
    await http()
      .post(`${T}/participants/${bookingOf(d1, a1).id}/correct-outcome`)
      .set(bearer(desk))
      .send({
        outcome: 'MORE_TRAINING_REQUIRED',
        feedback: 'Re-read',
        reason: 'Wrong student',
      })
      .expect(200);
    expect((await theoryOf(desk, a1)).summary.progressStatus).toBe(
      'IN_PROGRESS',
    );
    // The correction keeps both feedback texts in the history.
    const firstBooking = (await theoryOf(desk, a1)).history.items.find(
      (h: { id: string }) => h.id === bookingOf(d1, a1).id,
    );
    expect(
      firstBooking.events
        .filter((e: { kind: string }) => e.kind.startsWith('OUTCOME'))
        .map((e: { kind: string; outcome: string; feedback: string }) => [
          e.kind,
          e.outcome,
          e.feedback,
        ]),
    ).toEqual([
      [
        'OUTCOME_RECORDED',
        'SUFFICIENT',
        `Feedback for ${a1.applicationNumber}`,
      ],
      ['OUTCOME_CORRECTED', 'MORE_TRAINING_REQUIRED', 'Re-read'],
    ]);

    // Cycle 2: sufficient completes it; correcting attendance undoes it.
    const d2 = await run(s2.id, [a1], [[a1, 'SUFFICIENT']]);
    expect((await theoryOf(desk, a1)).summary).toMatchObject({
      currentCycle: 2,
      progressStatus: 'COMPLETED',
    });
    await http()
      .post(`${T}/participants/${bookingOf(d2, a1).id}/correct-attendance`)
      .set(bearer(desk))
      .send({ status: 'ABSENT', reason: 'Signed in for a friend' })
      .expect(200);
    const corrected = await theoryOf(desk, a1);
    expect(corrected.summary).toMatchObject({
      progressStatus: 'IN_PROGRESS',
      // The carried-over booking is still upcoming.
      summaryCode: 'SCHEDULED',
    });
    const latest = corrected.history.items[0];
    expect(latest).toMatchObject({ attendanceStatus: 'ABSENT', outcome: null });
    expect(latest.events.map((e: { kind: string }) => e.kind)).toEqual([
      'ENROLLED',
      'ATTENDED',
      'OUTCOME_RECORDED',
      'ATTENDANCE_CORRECTED',
    ]);
    expect(corrected.history.total).toBe(3);

    // Closing an application cancels only its outstanding bookings.
    const s3 = await session('03');
    await enrol(desk, s3.id, a2.id).expect(201);
    await enrol(desk, s3.id, a3.id).expect(201);
    const { financialSequence } = (
      await http()
        .get(`${base(a2.id)}/financial-summary`)
        .set(bearer(s.owner))
        .expect(200)
    ).body;
    await http()
      .post(`${base(a2.id)}/cancel`)
      .set(bearer(s.owner))
      .send({
        reason: 'Customer withdrew',
        financialDisposition: 'KEEP_RECEIVABLE',
        financialReason: 'Will pay later',
        expectedFinancialSequence: financialSequence,
      })
      .expect(200);
    const d3 = await detail(desk, s3.id);
    expect(d3.status).toBe('SCHEDULED');
    expect(
      d3.participants.map(
        (p: {
          application: { id: string };
          attendanceStatus: string;
          cancellation: { reason: string } | null;
        }) => [
          p.application.id,
          p.attendanceStatus,
          p.cancellation?.reason ?? null,
        ],
      ),
    ).toEqual([
      [a2.id, 'CANCELLED', 'Application cancelled'],
      [a3.id, 'PENDING', null],
    ]);
  });

  it('keeps bookings inside their school and branch, and follows the written test determination', async () => {
    const s = await onboard('DS714');
    const other = await onboard('DS715');
    const desk = await staff('DS714', s, 'FRONT_DESK');
    const instructor = await staff('DS714', s, 'INSTRUCTOR');
    const ownerId = (
      await prisma.tenantUser.findFirstOrThrow({
        where: { tenantId: s.tenantId, role: 'OWNER' },
      })
    ).id;
    const a1 = await open(s, await customer(s, '199112346401'));
    const running = (
      await createSession(desk, s, { trainerTenantUserId: ownerId }).expect(201)
    ).body;
    await enrol(desk, running.id, a1.id).expect(201);
    await http()
      .post(`${T}/sessions/${running.id}/start`)
      .set(bearer(s.owner))
      .expect(200);
    const pid = bookingOf(await detail(desk, running.id), a1).id;

    // Another school, or a trainer not assigned to the session: not found.
    for (const token of [other.owner, instructor]) {
      await http()
        .post(`${T}/participants/${pid}/attendance`)
        .set(bearer(token))
        .send({ status: 'ATTENDED' })
        .expect(404);
      await http()
        .post(`${T}/participants/${pid}/outcome`)
        .set(bearer(token))
        .send({ outcome: 'SUFFICIENT', feedback: 'x' })
        .expect(404);
    }
    await http()
      .post(`${T}/participants/${pid}/cancel`)
      .set(bearer(other.owner))
      .send({ reason: 'x' })
      .expect(404);
    await scan(other.owner, running.id, a1).expect(404);

    // Heavy class: theory follows the written test's DMT confirmation.
    const heavy = await open(s, await customer(s, '199112346402'), {
      type: 'EXTEND_HEAVY_CLASS',
      classes: ['C'],
      existingLicence: {
        classes: [{ vehicleClassCode: 'C1', firstObtainedAt: '2018-01-01' }],
      },
    });
    const later = (
      await createSession(desk, s, {
        scheduledStartAt: at('06', '09:00'),
        scheduledEndAt: at('06', '10:00'),
      }).expect(201)
    ).body;
    await enrol(desk, later.id, heavy.id)
      .expect(409)
      .expect(({ body }) =>
        expect(body.code).toBe('THEORY_TRAINING_NOT_APPLICABLE'),
      );
    const writtenTest = (
      await http()
        .get(`${base(heavy.id)}/stages`)
        .set(bearer(s.owner))
        .expect(200)
    ).body.items.find(
      (x: { stageType: string }) => x.stageType === 'WRITTEN_TEST',
    );
    const determine = (applicability: string) =>
      http()
        .post(`${base(heavy.id)}/stages/${writtenTest.id}/determination`)
        .set(bearer(s.owner))
        .send({ applicability, notes: 'Confirmed with the DMT' });
    await determine('REQUIRED').expect(200);
    await enrol(desk, later.id, heavy.id).expect(201);
    await determine('EXEMPT').expect(200);
    const booking = bookingOf(
      {
        participants: (await detail(desk, later.id)).participants.map(
          (p: object) => ({ ...p, attendanceStatus: 'X' }),
        ),
      },
      heavy,
    );
    expect(
      (await detail(desk, later.id)).participants.find(
        (p: { id: string }) => p.id === booking.id,
      ),
    ).toMatchObject({
      attendanceStatus: 'CANCELLED',
      cancellation: {
        reason:
          'Written test training is no longer needed for this application',
      },
    });
    expect((await theoryOf(desk, heavy)).summary).toMatchObject({
      applicability: 'EXEMPT',
      summaryCode: 'NOT_REQUIRED',
    });
  });
});
