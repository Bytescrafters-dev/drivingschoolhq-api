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

describe('Written tests (e2e)', () => {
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
      advance?: string;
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
      ...(options.advance
        ? { advancePayment: { amount: options.advance, method: 'CASH' } }
        : {}),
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

  type App = Awaited<ReturnType<typeof open>>;
  const W = '/tenant/written-tests';
  const colombo = (days = 0) =>
    new Date(Date.now() + 5.5 * 3600_000 + days * 86_400_000)
      .toISOString()
      .slice(0, 10);
  const activate = (app: App) =>
    prisma.licenceApplication.update({
      where: { id: app.id },
      data: { status: 'ACTIVE', activatedAt: new Date() },
    });
  const tests = (id: string) => `${base(id)}/written-tests`;
  const overview = async (token: string, app: App) =>
    (await http().get(tests(app.id)).set(bearer(token)).expect(200)).body;
  const readiness = async (token: string, app: App, date: string) =>
    (
      await http()
        .get(`${tests(app.id)}/readiness?date=${date}`)
        .set(bearer(token))
        .expect(200)
    ).body;
  /** Schedules after reviewing readiness (acknowledging what it asks). */
  const scheduleExpect = async (
    status: number,
    token: string,
    app: App,
    date: string,
    extra: object = {},
  ) => {
    const r = await readiness(token, app, date);
    return http()
      .post(tests(app.id))
      .set(bearer(token))
      .send({
        requestId: crypto.randomUUID(),
        scheduledDate: date,
        acknowledgedWarningCodes: r.acknowledgementsRequired,
        expectedReadinessFingerprint: r.fingerprint,
        ...extra,
      })
      .expect(status);
  };
  const schedule = (
    token: string,
    app: App,
    date: string,
    extra: object = {},
  ) => scheduleExpect(201, token, app, date, extra);
  const command = (
    token: string,
    attemptId: string,
    action: string,
    body: object,
  ) => http().post(`${W}/${attemptId}/${action}`).set(bearer(token)).send(body);
  const finance = async (token: string, app: App) =>
    (
      await http()
        .get(`${base(app.id)}/financial-summary`)
        .set(bearer(token))
        .expect(200)
    ).body;
  const writtenStage = async (token: string, app: App) =>
    (
      await http()
        .get(`${base(app.id)}/stages`)
        .set(bearer(token))
        .expect(200)
    ).body.items.find(
      (x: { stageType: string }) => x.stageType === 'WRITTEN_TEST',
    );

  it('schedules active applications after a readiness review, with history', async () => {
    const s = await onboard('DS801');
    const instructor = await staff('DS801', s, 'INSTRUCTOR');
    const app = await open(s, await customer(s, '199112347101'));
    const later = colombo(7);

    // Drafts can't be scheduled.
    expect((await readiness(s.owner, app, later)).blockers).toEqual([
      expect.objectContaining({ code: 'APPLICATION_NOT_ACTIVE_FOR_EXAM' }),
    ]);
    expect((await scheduleExpect(409, s.owner, app, later)).body.code).toBe(
      'APPLICATION_NOT_ACTIVE_FOR_EXAM',
    );

    await activate(app);
    const r = await readiness(s.owner, app, later);
    expect(r).toMatchObject({
      date: later,
      blockers: [],
      acknowledgementsRequired: ['THEORY_TRAINING_INCOMPLETE'],
    });
    expect(r.warnings.map((w: { code: string }) => w.code)).toEqual([
      'THEORY_TRAINING_INCOMPLETE',
      'MEDICAL_NOT_CLEARED',
      'DOCUMENTS_NOT_COLLECTED',
      'OUTSTANDING_BALANCE',
    ]);
    const post = (body: object) =>
      http()
        .post(tests(app.id))
        .set(bearer(s.owner))
        .send({
          requestId: crypto.randomUUID(),
          scheduledDate: later,
          ...body,
        });
    await post({})
      .expect(409)
      .expect(({ body }) =>
        expect(body.code).toBe('EXAM_READINESS_ACKNOWLEDGEMENT_REQUIRED'),
      );
    await post({
      acknowledgedWarningCodes: ['THEORY_TRAINING_INCOMPLETE'],
      expectedReadinessFingerprint: 'f'.repeat(64),
    })
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe('EXAM_READINESS_CHANGED'));
    await post({
      scheduledDate: colombo(-1),
      acknowledgedWarningCodes: r.acknowledgementsRequired,
      expectedReadinessFingerprint: r.fingerprint,
    })
      .expect(400)
      .expect(({ body }) => expect(body.code).toBe('EXAM_APPOINTMENT_IN_PAST'));
    const scheduled = (
      await schedule(s.owner, app, later, {
        scheduledTime: '09:30',
        location: 'Werahera',
      })
    ).body;
    const first = scheduled.writtenTests.history.items[0];
    expect(first).toMatchObject({
      appointmentNumber: 1,
      status: 'SCHEDULED',
      appointment: {
        scheduledDate: later,
        scheduledTime: '09:30',
        location: 'Werahera',
      },
      acknowledgements: [{ warningCode: 'THEORY_TRAINING_INCOMPLETE' }],
    });
    expect(scheduled.writtenTests.summary).toMatchObject({
      summaryCode: 'SCHEDULED',
      progressStatus: 'IN_PROGRESS',
      currentAppointment: { id: first.id },
    });
    expect((await writtenStage(instructor, app)).progressStatus).toBe(
      'IN_PROGRESS',
    );
    expect(
      (await scheduleExpect(409, s.owner, app, colombo(9))).body.code,
    ).toBe('UNRESOLVED_WRITTEN_TEST_EXISTS');

    // A typo fix is not a cancellation; stale versions are refused.
    await command(s.owner, first.id, 'correct-appointment', {
      expectedVersion: first.version,
      reason: 'Wrong venue',
      location: 'Narahenpita',
    }).expect(200);
    await command(s.owner, first.id, 'correct-appointment', {
      expectedVersion: first.version,
      reason: 'Again',
      location: 'Kandy',
    })
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe('CONCURRENT_MODIFICATION'));

    // Reschedule: the old one is cancelled, the new one linked.
    const r2 = await readiness(s.owner, app, colombo(14));
    expect(r2.blockers).toEqual([
      expect.objectContaining({ code: 'UNRESOLVED_WRITTEN_TEST_EXISTS' }),
    ]);
    const moved = (
      await command(s.owner, first.id, 'reschedule', {
        requestId: crypto.randomUUID(),
        reason: 'DMT moved the date',
        scheduledDate: colombo(14),
        acknowledgedWarningCodes: ['THEORY_TRAINING_INCOMPLETE'],
        expectedReadinessFingerprint: r.fingerprint,
      }).expect(201)
    ).body.writtenTests;
    expect(
      moved.history.items.map(
        (a: {
          appointmentNumber: number;
          status: string;
          rescheduledFromAttemptId: string | null;
        }) => [a.appointmentNumber, a.status, a.rescheduledFromAttemptId],
      ),
    ).toEqual([
      [2, 'SCHEDULED', first.id],
      [1, 'CANCELLED', null],
    ]);
    expect(
      moved.history.items[1].history.map((e: { kind: string }) => e.kind),
    ).toEqual(['SCHEDULED', 'APPOINTMENT_CORRECTED', 'CANCELLED']);
    const cancelled = (
      await command(s.owner, moved.history.items[0].id, 'cancel', {
        reason: 'Customer travelling',
      }).expect(200)
    ).body.writtenTests;
    expect(cancelled.summary).toMatchObject({
      summaryCode: 'NOT_SCHEDULED',
      progressStatus: 'PENDING',
      counts: { appointments: 2, cancelled: 2, attended: 0 },
    });

    // Exempt, on hold and read-only staff.
    const exempt = await open(s, await customer(s, '199112347102'), {
      type: 'EXTEND_LIGHT_CLASS',
      classes: ['A'],
      existingLicence: { classes: [{ vehicleClassCode: 'B' }] },
    });
    await activate(exempt);
    expect((await readiness(s.owner, exempt, later)).blockers[0].code).toBe(
      'WRITTEN_TEST_NOT_APPLICABLE',
    );
    await prisma.licenceApplication.update({
      where: { id: app.id },
      data: { status: 'ON_HOLD', heldAt: new Date(), holdReason: 'Travel' },
    });
    expect((await readiness(s.owner, app, later)).blockers[0].code).toBe(
      'APPLICATION_NOT_ACTIVE_FOR_EXAM',
    );
    await http().get(tests(app.id)).set(bearer(instructor)).expect(200);
    await http()
      .post(tests(app.id))
      .set(bearer(instructor))
      .send({ requestId: crypto.randomUUID(), scheduledDate: later })
      .expect(403);
  });

  it('records attendance, results, reattempts and a re-examination fee', async () => {
    const s = await onboard('DS802');
    const app = await open(s, await customer(s, '199112347201'), {
      advance: '15000',
    });
    await activate(app);
    const today = colombo();
    const first = (await schedule(s.owner, app, today)).body.writtenTests
      .history.items[0];

    await command(s.owner, first.id, 'record-attendance', {
      status: 'ATTENDED',
      actualExamDate: colombo(1),
    })
      .expect(400)
      .expect(({ body }) => expect(body.code).toBe('EXAM_EVENT_IN_FUTURE'));
    await command(s.owner, first.id, 'record-attendance', {
      status: 'ATTENDED',
      actualExamDate: today,
    }).expect(200);
    await command(s.owner, first.id, 'cancel', { reason: 'x' })
      .expect(409)
      .expect(({ body }) =>
        expect(body.code).toBe('INVALID_WRITTEN_TEST_TRANSITION'),
      );
    await command(s.owner, first.id, 'record-result', {
      result: 'PASSED',
      reExaminationFee: { amount: '500', expectedFinancialSequence: 0 },
    })
      .expect(400)
      .expect(({ body }) =>
        expect(body.code).toBe('WRITTEN_TEST_OPTION_REQUIRES_FAILURE'),
      );

    // Failed + agreed fee in one step: 25,000 → 25,500; paid 15,000; owed 10,500.
    const { financialSequence } = await finance(s.owner, app);
    const failBody = {
      result: 'FAILED',
      score: 22,
      maximumScore: 40,
      reExaminationFee: {
        amount: '500',
        expectedFinancialSequence: financialSequence,
        notes: 'Agreed with the customer',
      },
    };
    const failed = (
      await command(s.owner, first.id, 'record-result', failBody).expect(200)
    ).body;
    expect(failed.writtenTests.summary).toMatchObject({
      summaryCode: 'FOLLOW_UP',
      counts: { attended: 1, failed: 1 },
    });
    expect(failed.writtenTests.history.items[0]).toMatchObject({
      status: 'COMPLETED',
      result: 'FAILED',
      score: 22,
      actualExamDate: today,
      reExaminationFee: {
        previousAmount: '25000.00',
        agreedAmount: '25500.00',
      },
    });
    expect(await finance(s.owner, app)).toMatchObject({
      agreedPrice: '25500.00',
      netCollected: '15000.00',
      outstanding: '10500.00',
    });
    // A retry changes nothing; a second fee is refused.
    await command(s.owner, first.id, 'record-result', failBody).expect(200);
    expect((await finance(s.owner, app)).agreedPrice).toBe('25500.00');
    await command(s.owner, first.id, 're-examination-fee', {
      amount: '500',
      expectedFinancialSequence: (await finance(s.owner, app))
        .financialSequence,
    })
      .expect(409)
      .expect(({ body }) =>
        expect(body.code).toBe('WRITTEN_TEST_FEE_ALREADY_RECORDED'),
      );
    // The customer pays the 500 separately.
    await http()
      .post(`${base(app.id)}/payments`)
      .set(bearer(s.owner))
      .send({ requestId: crypto.randomUUID(), amount: '500', method: 'CASH' })
      .expect(201);
    expect((await finance(s.owner, app)).outstanding).toBe('10000.00');

    // Reattempt, attendance and pass in one command.
    const second = (await schedule(s.owner, app, today)).body.writtenTests
      .summary.currentAppointment;
    await command(s.owner, second.id, 'record-result', { result: 'PASSED' })
      .expect(400)
      .expect(({ body }) =>
        expect(body.code).toBe('ACTUAL_EXAM_DATE_REQUIRED'),
      );
    const passed = (
      await command(s.owner, second.id, 'record-result', {
        result: 'PASSED',
        actualExamDate: today,
        score: 41,
        maximumScore: 40,
      }).expect(400)
    ).body;
    expect(passed.code).toBe('WRITTEN_TEST_SCORE_INVALID');
    const done = (
      await command(s.owner, second.id, 'record-result', {
        result: 'PASSED',
        actualExamDate: today,
        score: 35,
        maximumScore: 40,
      }).expect(200)
    ).body.writtenTests;
    expect(done.summary).toMatchObject({
      summaryCode: 'PASSED',
      progressStatus: 'COMPLETED',
      effectivePass: { attemptId: second.id, actualExamDate: today },
      counts: { appointments: 2, attended: 2, passed: 1, failed: 1, absent: 0 },
    });
    expect((await writtenStage(s.owner, app)).writtenTest.summaryCode).toBe(
      'PASSED',
    );
    expect(
      (await scheduleExpect(409, s.owner, app, colombo(3))).body.code,
    ).toBe('WRITTEN_TEST_ALREADY_PASSED');

    // Absence: only once the appointment has started; no fee for it.
    const other = await open(s, await customer(s, '199112347202'));
    await activate(other);
    const future = (await schedule(s.owner, other, colombo(3))).body
      .writtenTests.summary.currentAppointment;
    await command(s.owner, future.id, 'record-attendance', { status: 'ABSENT' })
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe('EXAM_NOT_YET_HELD'));
    await command(s.owner, future.id, 'cancel', { reason: 'Moved' }).expect(
      200,
    );
    const todays = (await schedule(s.owner, other, today)).body.writtenTests
      .summary.currentAppointment;
    const absent = (
      await command(s.owner, todays.id, 'record-attendance', {
        status: 'ABSENT',
        notes: 'Did not come',
      }).expect(200)
    ).body.writtenTests;
    expect(absent.summary).toMatchObject({
      summaryCode: 'FOLLOW_UP',
      counts: { absent: 1, attended: 0 },
    });
    await command(s.owner, todays.id, 're-examination-fee', {
      amount: '500',
      expectedFinancialSequence: (await finance(s.owner, other))
        .financialSequence,
    })
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe('WRITTEN_TEST_NOT_FAILED'));
  });

  it('corrects results, records past exams and keeps a pass through class changes and closure', async () => {
    const s = await onboard('DS803');
    const desk = await staff('DS803', s, 'FRONT_DESK');
    const today = colombo();
    const app = await open(s, await customer(s, '199112347301'));
    await activate(app);
    const attempt = (await schedule(desk, app, today)).body.writtenTests.summary
      .currentAppointment;
    const failed = (
      await command(desk, attempt.id, 'record-result', {
        result: 'FAILED',
        actualExamDate: today,
        reExaminationFee: {
          amount: '750',
          expectedFinancialSequence: (await finance(desk, app))
            .financialSequence,
        },
        reopenTheoryTraining: { reason: 'Needs more practice' },
      }).expect(200)
    ).body;
    // Theory training wasn't completed: nothing to reopen.
    expect(failed.theoryTraining).toBe('ALREADY_INCOMPLETE');
    const version = failed.writtenTests.history.items[0].version;

    // Corrections are for managers, with a reason; the old values are kept.
    const correct = (token: string, body: object) =>
      command(token, attempt.id, 'correct-result', {
        expectedVersion: version,
        reason: 'Result sheet misread',
        status: 'COMPLETED',
        result: 'PASSED',
        ...body,
      });
    await correct(desk, {}).expect(403);
    const corrected = (await correct(s.owner, {}).expect(200)).body;
    expect(corrected.financialReviewRequired).toBe(true);
    expect(corrected.writtenTests.summary).toMatchObject({
      summaryCode: 'PASSED',
      progressStatus: 'COMPLETED',
    });
    expect(
      corrected.writtenTests.history.items[0].history.at(-1),
    ).toMatchObject({
      kind: 'RESULT_CORRECTED',
      previous: { result: 'FAILED' },
      next: { result: 'PASSED' },
      notes: 'Result sheet misread',
    });
    // The fee revision stays (review only; nothing reversed).
    expect((await finance(s.owner, app)).agreedPrice).toBe('25750.00');
    expect(
      await prisma.tenantAuditLog.count({
        where: {
          targetId: app.id,
          action: 'WRITTEN_TEST_FINANCIAL_REVIEW_REQUIRED',
        },
      }),
    ).toBe(1);
    await correct(s.owner, {}).expect(409); // stale version

    // A past exam never scheduled here (drafts too), then a class change.
    const draft = await open(s, await customer(s, '199112347302'));
    await http()
      .post(`${tests(draft.id)}/historical-record`)
      .set(bearer(desk))
      .send({
        requestId: crypto.randomUUID(),
        reason: 'x',
        status: 'COMPLETED',
        result: 'PASSED',
        actualExamDate: colombo(-10),
      })
      .expect(403);
    const historical = (
      await http()
        .post(`${tests(draft.id)}/historical-record`)
        .set(bearer(s.owner))
        .send({
          requestId: crypto.randomUUID(),
          reason: 'Sat the exam before joining the school',
          status: 'COMPLETED',
          result: 'PASSED',
          actualExamDate: colombo(-10),
          examReference: 'DMT-55',
        })
        .expect(201)
    ).body.writtenTests;
    expect(historical.summary).toMatchObject({
      summaryCode: 'PASSED',
      progressStatus: 'COMPLETED',
    });
    expect(historical.history.items[0]).toMatchObject({
      historical: true,
      actualExamDate: colombo(-10),
    });
    await http()
      .post(`${tests(draft.id)}/historical-record`)
      .set(bearer(s.owner))
      .send({
        requestId: crypto.randomUUID(),
        reason: 'x',
        status: 'COMPLETED',
        result: 'PASSED',
        actualExamDate: colombo(1),
      })
      .expect(400)
      .expect(({ body }) => expect(body.code).toBe('EXAM_EVENT_IN_FUTURE'));
    const draftSequence = (await finance(s.owner, draft)).financialSequence;
    await http()
      .post(`${base(draft.id)}/class-amendments`)
      .set(bearer(s.owner))
      .send({
        expectedFinancialSequence: draftSequence,
        add: ['A1'],
        reason: 'Customer request',
        price: { unchanged: true },
      })
      .expect(201);
    expect((await writtenStage(s.owner, draft)).writtenTest).toMatchObject({
      summaryCode: 'PASSED',
      progressStatus: 'COMPLETED',
    });

    // Closing cancels a SCHEDULED appointment automatically (audited).
    const closing = await open(s, await customer(s, '199112347303'), {
      free: true,
    });
    await activate(closing);
    const open1 = (await schedule(desk, closing, colombo(5))).body.writtenTests
      .summary.currentAppointment;
    await http()
      .post(`${base(closing.id)}/cancel`)
      .set(bearer(s.owner))
      .send({ reason: 'Customer withdrew' })
      .expect(200);
    expect(
      (await overview(desk, closing)).summary.closedWithOpenAppointment,
    ).toBe(false);
    expect(
      (
        await prisma.writtenTestAttempt.findUniqueOrThrow({
          where: { id: open1.id },
        })
      ).status,
    ).toBe('CANCELLED');
    expect(
      await prisma.tenantAuditLog.count({
        where: { action: 'WRITTEN_TEST_AUTO_CANCELLED' },
      }),
    ).toBe(1);
    await command(desk, open1.id, 'record-result', {
      result: 'PASSED',
      actualExamDate: today,
    }).expect(409);
  });

  it('lists open applications in exclusive workspace queues', async () => {
    const s = await onboard('DS804');
    const other = await onboard('DS805');
    const today = colombo();
    const mk = async (nic: string, opts: object = {}) =>
      open(s, await customer(s, nic), opts);
    const notScheduled = await mk('199112347401');
    const upcoming = await mk('199112347402');
    const awaiting = await mk('199112347403');
    const followUp = await mk('199112347404');
    const draft = await mk('199112347405');
    const exempt = await mk('199112347406', {
      type: 'EXTEND_LIGHT_CLASS',
      classes: ['A'],
      existingLicence: { classes: [{ vehicleClassCode: 'B' }] },
    });
    const closed = await mk('199112347407', { free: true });
    for (const a of [
      notScheduled,
      upcoming,
      awaiting,
      followUp,
      exempt,
      closed,
    ])
      await activate(a);
    await schedule(s.owner, upcoming, colombo(5));
    const aw = (await schedule(s.owner, awaiting, today)).body.writtenTests
      .summary.currentAppointment;
    await command(s.owner, aw.id, 'record-attendance', {
      status: 'ATTENDED',
      actualExamDate: today,
    }).expect(200);
    const fu = (await schedule(s.owner, followUp, today)).body.writtenTests
      .summary.currentAppointment;
    await command(s.owner, fu.id, 'record-attendance', {
      status: 'ABSENT',
    }).expect(200);
    await http()
      .post(`${base(closed.id)}/cancel`)
      .set(bearer(s.owner))
      .send({ reason: 'x' })
      .expect(200);

    const list = async (query = '') =>
      (
        await http()
          .get(`${W}?${query}`)
          .set(bearer(s.owner))
          .set('X-Branch-Id', s.mainBranchId)
          .expect(200)
      ).body;
    const all = await list('pageSize=50');
    const queueOf = (app: App) =>
      all.items.find(
        (r: { application: { id: string } }) => r.application.id === app.id,
      )?.queue;
    expect(all.total).toBe(5);
    expect(
      [notScheduled, upcoming, awaiting, followUp, draft].map(queueOf),
    ).toEqual([
      'NOT_SCHEDULED',
      'UPCOMING',
      'AWAITING',
      'FOLLOW_UP',
      'NOT_SCHEDULED',
    ]);
    expect(queueOf(exempt)).toBeUndefined();
    expect(queueOf(closed)).toBeUndefined();
    expect(all.counts).toMatchObject({
      ALL: 5,
      NOT_SCHEDULED: 2,
      UPCOMING: 1,
      AWAITING: 1,
      FOLLOW_UP: 1,
      PASSED: 0,
    });
    expect(
      (await list('queue=FOLLOW_UP')).items.map(
        (r: { application: { id: string } }) => r.application.id,
      ),
    ).toEqual([followUp.id]);
    expect((await list(`search=${upcoming.applicationNumber}`)).total).toBe(1);
    const paged = await list('pageSize=2&page=3');
    expect(paged).toMatchObject({ total: 5, page: 3 });
    expect(paged.items).toHaveLength(1);
    expect(
      (await list(`from=${colombo(1)}`)).items.map(
        (r: { application: { id: string } }) => r.application.id,
      ),
    ).toEqual([upcoming.id]);

    // Another school can't reach the appointments.
    await http().get(`${W}/${aw.id}`).set(bearer(other.owner)).expect(404);
    await command(other.owner, aw.id, 'cancel', { reason: 'x' }).expect(404);
  });

  it('keeps exams inside their branch, hides fees, and guards holds, closures and confirmations', async () => {
    const s = await onboard('DS806');
    const instructor = await staff('DS806', s, 'INSTRUCTOR');
    const desk = await staff('DS806', s, 'FRONT_DESK');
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
    const kandyDesk = await firstLogin('DS806', 'kandy.desk@school.lk');
    const today = colombo();

    // A failure with a fee; then a retry that adds a fee it never had.
    const app = await open(s, await customer(s, '199112347601'));
    await activate(app);
    const first = (await schedule(desk, app, today)).body.writtenTests.summary
      .currentAppointment;
    await command(desk, first.id, 'record-result', {
      result: 'FAILED',
      actualExamDate: today,
    }).expect(200);
    await command(desk, first.id, 'record-result', {
      result: 'FAILED',
      actualExamDate: today,
      reExaminationFee: {
        amount: '400',
        expectedFinancialSequence: (await finance(desk, app)).financialSequence,
      },
    })
      .expect(409)
      .expect(({ body }) =>
        expect(body.code).toBe('WRITTEN_TEST_RESULT_ALREADY_RECORDED'),
      );
    await command(desk, first.id, 're-examination-fee', {
      amount: '400',
      expectedFinancialSequence: 0,
    })
      .expect(409)
      .expect(({ body }) =>
        expect(body.code).toBe('APPLICATION_PRICE_REVISION_CONFLICT'),
      );
    const sequence = (await finance(desk, app)).financialSequence;
    await command(desk, first.id, 're-examination-fee', {
      amount: '400',
      expectedFinancialSequence: sequence,
    }).expect(200);
    // Money stays with finance staff.
    const seen = await overview(instructor, app);
    expect(seen.history.items[0]).not.toHaveProperty('reExaminationFee');
    expect(
      (await overview(desk, app)).history.items[0].reExaminationFee,
    ).toMatchObject({ agreedAmount: '25400.00' });
    const history = (
      await http()
        .get(`${base(app.id)}/financial-history`)
        .set(bearer(desk))
        .expect(200)
    ).body;
    expect(JSON.stringify(history)).toContain(first.id);

    // Another branch's staff can't reach the appointment or its queue.
    await http()
      .get(`${W}/${first.id}`)
      .set(bearer(kandyDesk))
      .expect(404)
      .expect(({ body }) => expect(body.code).toBe('WRITTEN_TEST_NOT_FOUND'));
    await command(kandyDesk, first.id, 'cancel', { reason: 'x' })
      .expect(404)
      .expect(({ body }) => expect(body.code).toBe('WRITTEN_TEST_NOT_FOUND'));
    await http()
      .get(W)
      .set(bearer(kandyDesk))
      .set('X-Branch-Id', s.mainBranchId)
      .expect(403);

    // A pass corrected to a fail takes the completion away.
    const second = (await schedule(desk, app, today)).body.writtenTests.summary
      .currentAppointment;
    const passed = (
      await command(desk, second.id, 'record-result', {
        result: 'PASSED',
        actualExamDate: today,
      }).expect(200)
    ).body;
    expect((await writtenStage(desk, app)).progressStatus).toBe('COMPLETED');
    await command(s.owner, second.id, 'correct-result', {
      expectedVersion: passed.writtenTests.history.items[0].version,
      reason: 'Wrong applicant',
      status: 'COMPLETED',
      result: 'FAILED',
    }).expect(200);
    expect((await writtenStage(desk, app)).progressStatus).toBe('IN_PROGRESS');

    // On hold: no scheduling or rescheduling by typo-fix, but outcomes of an
    // existing appointment can be recorded.
    const held = await open(s, await customer(s, '199112347602'));
    await activate(held);
    const appt = (await schedule(desk, held, today)).body.writtenTests.summary
      .currentAppointment;
    await prisma.licenceApplication.update({
      where: { id: held.id },
      data: { status: 'ON_HOLD', heldAt: new Date(), holdReason: 'Travel' },
    });
    const version = (await overview(desk, held)).history.items[0].version;
    await command(desk, appt.id, 'correct-appointment', {
      expectedVersion: version,
      reason: 'Moved',
      scheduledDate: colombo(20),
    })
      .expect(409)
      .expect(({ body }) =>
        expect(body.code).toBe('APPLICATION_NOT_ACTIVE_FOR_EXAM'),
      );
    await command(desk, appt.id, 'correct-appointment', {
      expectedVersion: version,
      reason: 'Venue typo',
      location: 'Werahera',
    }).expect(200);
    await command(desk, appt.id, 'record-attendance', {
      status: 'ATTENDED',
      actualExamDate: today,
    }).expect(200);

    // Closed: front desk can't edit appointments.
    const closing = await open(s, await customer(s, '199112347603'), {
      free: true,
    });
    await activate(closing);
    const c = (await schedule(desk, closing, colombo(4))).body.writtenTests;
    await http()
      .post(`${base(closing.id)}/cancel`)
      .set(bearer(s.owner))
      .send({ reason: 'x' })
      .expect(200);
    await command(
      desk,
      c.summary.currentAppointment.id,
      'correct-appointment',
      {
        expectedVersion: c.history.items[0].version,
        reason: 'x',
        location: 'Elsewhere',
      },
    )
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe('APPLICATION_NOT_OPEN'));

    // A conditional written test with a pass can't be determined exempt.
    const heavy = await open(s, await customer(s, '199112347604'), {
      type: 'EXTEND_HEAVY_CLASS',
      classes: ['C'],
      existingLicence: {
        classes: [{ vehicleClassCode: 'C1', firstObtainedAt: '2018-01-01' }],
      },
    });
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
    await http()
      .post(`${tests(heavy.id)}/historical-record`)
      .set(bearer(s.owner))
      .send({
        requestId: crypto.randomUUID(),
        reason: 'Sat it earlier',
        status: 'COMPLETED',
        result: 'PASSED',
        actualExamDate: colombo(-5),
      })
      .expect(201);
    await determine('EXEMPT')
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe('WRITTEN_TEST_HAS_RECORDS'));
  });
});
