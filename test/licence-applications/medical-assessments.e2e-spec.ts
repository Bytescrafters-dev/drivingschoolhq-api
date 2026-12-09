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
import {
  InMemoryObjectStorage,
  JPEG_BYTES,
  PDF_BYTES,
} from '../support/storage-fakes.js';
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

describe('Medical assessments (e2e)', () => {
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

  const base = (id: string) => `/tenant/licence-applications/${id}`;

  async function open(
    s: School,
    customerId: string,
    options: { branchId?: string; free?: boolean; classes?: string[] } = {},
  ) {
    const type = 'FIRST_LIGHT_LICENCE';
    const body = {
      requestId: crypto.randomUUID(),
      customerId,
      applicationTypeId: await applicationTypeId(prisma, type),
      expectedVersionId: versions[type],
      vehicleClassCodes: options.classes ?? ['A', 'B'],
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
    };
  }

  type Application = Awaited<ReturnType<typeof open>>;
  const classId = (app: Application, code: string) =>
    app.vehicleClasses.find((c) => c.vehicleClass.code === code)!.id;
  const medical = (id: string) => `${base(id)}/medical-assessments`;
  const overview = async (token: string, id: string) =>
    (await http().get(medical(id)).set(bearer(token)).expect(200)).body;
  const post = (token: string, path: string, body: object = {}) =>
    http().post(path).set(bearer(token)).send(body);
  const stageProgress = async (token: string, id: string) =>
    (
      await http()
        .get(`${base(id)}/stages`)
        .set(bearer(token))
        .expect(200)
    ).body.items.find(
      (s: { stageType: string }) => s.stageType === 'MEDICAL_ASSESSMENT',
    ).progressStatus as string;

  /** Yesterday in Colombo: a safe past assessment date. */
  const yesterday = () => {
    const now = new Date(Date.now() + 5.5 * 3600_000 - 86_400_000);
    return now.toISOString().slice(0, 10);
  };
  const daysAgo = (n: number) =>
    new Date(Date.now() + 5.5 * 3600_000 - n * 86_400_000)
      .toISOString()
      .slice(0, 10);

  it('tracks an appointment through to its result, keeping its history', async () => {
    const s = await onboard('DS601');
    const desk = await staff('DS601', s, 'FRONT_DESK');
    const app = await open(s, await customer(s, '199112345901'));
    const [a, b] = [classId(app, 'A'), classId(app, 'B')];
    expect(await stageProgress(desk, app.id)).toBe('PENDING');
    expect((await overview(desk, app.id)).summary).toMatchObject({
      progressStatus: 'PENDING',
      summaryCode: 'NO_ASSESSMENT',
    });

    const scheduled = (
      await post(desk, medical(app.id), {
        requestId: crypto.randomUUID(),
        scheduledAt: '2026-12-20T09:30:00+05:30',
        appointmentReference: 'NTMI-77',
        provider: 'NTMI',
        location: 'Narahenpita',
      }).expect(201)
    ).body;
    expect(scheduled.summary).toMatchObject({
      progressStatus: 'IN_PROGRESS',
      summaryCode: 'APPOINTMENT_SCHEDULED',
      nextAppointmentAt: '2026-12-20T04:00:00.000Z',
    });
    expect(await stageProgress(desk, app.id)).toBe('IN_PROGRESS');
    const aid = scheduled.assessments[0].id as string;
    const item = `${medical(app.id)}/${aid}`;

    // Reschedule, then a detail change, then a no-op.
    await http()
      .patch(item)
      .set(bearer(desk))
      .send({ scheduledAt: '2026-12-22T10:00:00+05:30' })
      .expect(200);
    await http()
      .patch(item)
      .set(bearer(desk))
      .send({ location: 'Kandy' })
      .expect(200);
    await http()
      .patch(item)
      .set(bearer(desk))
      .send({ location: 'Kandy' })
      .expect(200);

    await http()
      .patch(item)
      .set(bearer(desk))
      .send({ scheduledAt: null })
      .expect(400)
      .expect(({ body }) =>
        expect(body.code).toBe('MEDICAL_APPOINTMENT_TIME_REQUIRED'),
      );

    const attended = (await post(desk, `${item}/mark-attended`).expect(200))
      .body;
    expect(attended.summary.summaryCode).toBe('AWAITING_RESULT');
    await post(desk, `${item}/mark-attended`)
      .expect(409)
      .expect(({ body }) =>
        expect(body.code).toBe('MEDICAL_ASSESSMENT_NOT_SCHEDULED'),
      );

    const recorded = (
      await post(desk, `${item}/record-result`, {
        assessmentDate: yesterday(),
        certificateNumber: 'MED-001234',
        certificateIssuedDate: yesterday(),
        classResults: [
          { applicationVehicleClassId: a, outcome: 'FIT' },
          { applicationVehicleClassId: b, outcome: 'FIT_WITH_RESTRICTIONS' },
        ],
        restrictions: [
          {
            applicationVehicleClassId: b,
            restrictionType: 'CORRECTIVE_LENSES_REQUIRED',
            instructions: 'As stated on the certificate',
          },
        ],
      }).expect(200)
    ).body;
    expect(recorded.summary).toMatchObject({
      progressStatus: 'COMPLETED',
      summaryCode: 'COMPLETED',
      reasons: [],
      classes: [
        { code: 'A', current: { outcome: 'FIT', restrictions: [] } },
        {
          code: 'B',
          current: {
            outcome: 'FIT_WITH_RESTRICTIONS',
            restrictions: [
              {
                restrictionType: 'CORRECTIVE_LENSES_REQUIRED',
                appliesTo: 'CLASS',
              },
            ],
          },
        },
      ],
    });
    expect(await stageProgress(desk, app.id)).toBe('COMPLETED');
    const assessment = recorded.assessments[0];
    expect(assessment).toMatchObject({
      status: 'RESULT_RECORDED',
      provider: 'NTMI',
      location: 'Kandy',
      appointment: { appointmentReference: 'NTMI-77' },
      certificate: { number: 'MED-001234', expiryDate: null, file: null },
      result: { recordedBy: { fullName: 'The FRONT_DESK' } },
    });
    expect(assessment.history.map((e: { kind: string }) => e.kind)).toEqual([
      'SCHEDULED',
      'RESCHEDULED',
      'DETAILS_UPDATED',
      'MARKED_ATTENDED',
      'RESULT_RECORDED',
    ]);
    expect(assessment.history[1].scheduledAt).toBe('2026-12-22T04:30:00.000Z');

    // A recorded result is final.
    await post(desk, `${item}/record-result`, {
      assessmentDate: yesterday(),
      classResults: [{ applicationVehicleClassId: a, outcome: 'FIT' }],
    })
      .expect(409)
      .expect(({ body }) =>
        expect(body.code).toBe('MEDICAL_RESULT_ALREADY_FINAL'),
      );
    await http()
      .patch(item)
      .set(bearer(desk))
      .send({ location: 'Galle' })
      .expect(409)
      .expect(({ body }) =>
        expect(body.code).toBe('MEDICAL_ASSESSMENT_NOT_EDITABLE'),
      );
    await post(desk, `${item}/cancel`, { reason: 'x' })
      .expect(409)
      .expect(({ body }) =>
        expect(body.code).toBe('MEDICAL_ASSESSMENT_NOT_CANCELLABLE'),
      );

    // A cancelled appointment is kept but doesn't count.
    const second = (
      await post(desk, medical(app.id), {
        requestId: crypto.randomUUID(),
        scheduledAt: '2027-01-05T09:00:00+05:30',
      }).expect(201)
    ).body;
    expect(second.summary).toMatchObject({
      progressStatus: 'COMPLETED',
      warnings: ['REASSESSMENT_SCHEDULED'],
    });
    const secondId = second.assessments.find(
      (x: { status: string }) => x.status === 'SCHEDULED',
    ).id;
    const cancelled = (
      await post(desk, `${medical(app.id)}/${secondId}/cancel`, {
        reason: 'Not needed',
      }).expect(200)
    ).body;
    expect(cancelled.summary.warnings).toEqual([]);
    expect(
      cancelled.assessments.find((x: { id: string }) => x.id === secondId),
    ).toMatchObject({
      status: 'CANCELLED',
      cancellation: { reason: 'Not needed' },
    });

    // Audit: ids and class codes, never outcomes or notes.
    const audits = await prisma.tenantAuditLog.findMany({
      where: { targetId: app.id, action: { contains: 'MEDICAL' } },
      orderBy: { createdAt: 'asc' },
    });
    expect(audits.map((x) => x.action)).toEqual([
      'LICENCE_APPLICATION_MEDICAL_SCHEDULED',
      'LICENCE_APPLICATION_MEDICAL_RESCHEDULED',
      'LICENCE_APPLICATION_MEDICAL_APPOINTMENT_UPDATED',
      'LICENCE_APPLICATION_MEDICAL_ATTENDED',
      'LICENCE_APPLICATION_MEDICAL_RESULT_RECORDED',
      'LICENCE_APPLICATION_MEDICAL_SCHEDULED',
      'LICENCE_APPLICATION_MEDICAL_CANCELLED',
    ]);
    const text = JSON.stringify(audits);
    for (const secret of ['FIT', 'MED-001234', 'certificate', 'Not needed']) {
      expect(text).not.toContain(secret);
    }
  });

  it('records completed assessments, reassessments and corrections per class', async () => {
    const s = await onboard('DS602');
    const app = await open(s, await customer(s, '199112345911'));
    const other = await open(s, await customer(s, '199112345912'));
    const [a, b] = [classId(app, 'A'), classId(app, 'B')];
    const completed = (body: object) =>
      post(s.owner, `${medical(app.id)}/completed`, {
        requestId: crypto.randomUUID(),
        ...body,
      });

    // Validation.
    const bad: [object, number, string][] = [
      [
        {
          assessmentDate: '2999-01-01',
          classResults: [{ applicationVehicleClassId: a, outcome: 'FIT' }],
        },
        400,
        'MEDICAL_ASSESSMENT_DATE_IN_FUTURE',
      ],
      [
        {
          assessmentDate: '2026-02-30',
          classResults: [{ applicationVehicleClassId: a, outcome: 'FIT' }],
        },
        400,
        'INVALID_DATE',
      ],
      [
        {
          assessmentDate: yesterday(),
          certificateIssuedDate: daysAgo(3),
          certificateExpiryDate: daysAgo(5),
          classResults: [{ applicationVehicleClassId: a, outcome: 'FIT' }],
        },
        400,
        'CERTIFICATE_DATES_INVALID',
      ],
      [
        {
          assessmentDate: yesterday(),
          classResults: [
            { applicationVehicleClassId: classId(other, 'A'), outcome: 'FIT' },
          ],
        },
        404,
        'APPLICATION_VEHICLE_CLASS_NOT_FOUND',
      ],
      [
        {
          assessmentDate: yesterday(),
          classResults: [
            { applicationVehicleClassId: a, outcome: 'FIT_WITH_RESTRICTIONS' },
          ],
        },
        400,
        'MEDICAL_RESTRICTIONS_REQUIRED',
      ],
      [
        {
          assessmentDate: yesterday(),
          classResults: [
            { applicationVehicleClassId: a, outcome: 'FIT_WITH_RESTRICTIONS' },
          ],
          restrictions: [
            {
              applicationVehicleClassId: b,
              restrictionType: 'CORRECTIVE_LENSES_REQUIRED',
            },
          ],
        },
        400,
        'MEDICAL_RESTRICTION_CLASS_NOT_COVERED',
      ],
      [
        { assessmentDate: yesterday(), classResults: [] },
        400,
        'VALIDATION_FAILED',
      ],
      [
        {
          assessmentDate: yesterday(),
          classResults: [{ applicationVehicleClassId: a, outcome: 'MAYBE' }],
        },
        400,
        'VALIDATION_FAILED',
      ],
    ];
    for (const [body, status, code] of bad) {
      await completed(body)
        .expect(status)
        .expect(({ body: e }) => expect(e.code).toBe(code));
    }
    expect((await overview(s.owner, app.id)).assessments).toHaveLength(0);

    // Mixed outcomes: never a misleading overall FIT.
    const requestId = crypto.randomUUID();
    const first = {
      requestId,
      assessmentDate: daysAgo(10),
      certificateIssuedDate: daysAgo(10),
      classResults: [
        { applicationVehicleClassId: a, outcome: 'FIT' },
        { applicationVehicleClassId: b, outcome: 'NOT_FIT' },
      ],
    };
    const mixed = (
      await post(s.owner, `${medical(app.id)}/completed`, first).expect(201)
    ).body;
    expect(mixed.summary).toMatchObject({
      progressStatus: 'IN_PROGRESS',
      summaryCode: 'ACTION_REQUIRED',
      reasons: [{ code: 'NOT_FIT_REPORTED', classCodes: ['B'] }],
    });
    const firstId = mixed.assessments[0].id as string;
    // A retry records nothing new.
    await post(s.owner, `${medical(app.id)}/completed`, first).expect(201);
    expect((await overview(s.owner, app.id)).assessments).toHaveLength(1);
    await post(s.owner, `${medical(other.id)}/completed`, first)
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe('REQUEST_ID_REUSED'));
    // A request id used for an appointment can't record a result.
    const scheduleId = crypto.randomUUID();
    const appointment = (
      await post(s.owner, medical(app.id), {
        requestId: scheduleId,
        scheduledAt: '2027-01-05T09:00:00+05:30',
      }).expect(201)
    ).body.assessments.find(
      (x: { status: string }) => x.status === 'SCHEDULED',
    );
    await post(s.owner, `${medical(app.id)}/completed`, {
      ...first,
      requestId: scheduleId,
    })
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe('REQUEST_ID_REUSED'));
    await post(s.owner, `${medical(app.id)}/${appointment.id}/cancel`, {
      reason: 'Booked by mistake',
    }).expect(200);

    // A reassessment of B only keeps A's result.
    const reassessed = (
      await completed({
        assessmentDate: daysAgo(2),
        classResults: [
          {
            applicationVehicleClassId: b,
            outcome: 'FIT_WITH_RESTRICTIONS',
          },
        ],
        restrictionDetailsPending: true,
      }).expect(201)
    ).body;
    expect(reassessed.summary.classes).toMatchObject([
      { code: 'A', current: { assessmentId: firstId, outcome: 'FIT' } },
      {
        code: 'B',
        current: {
          outcome: 'FIT_WITH_RESTRICTIONS',
          restrictionDetailsPending: true,
        },
      },
    ]);
    expect(reassessed.summary.reasons).toEqual([
      { code: 'RESTRICTIONS_PENDING', classCodes: ['B'] },
    ]);
    const reassessmentId = reassessed.summary.classes[1].current.assessmentId;

    // A correction supersedes the result; the original stays.
    const corrected = (
      await post(s.owner, `${medical(app.id)}/${reassessmentId}/correct`, {
        requestId: crypto.randomUUID(),
        reason: 'Certificate misread',
        assessmentDate: daysAgo(2),
        classResults: [
          { applicationVehicleClassId: b, outcome: 'FIT_WITH_RESTRICTIONS' },
        ],
        restrictions: [{ restrictionType: 'AUTOMATIC_TRANSMISSION_ONLY' }],
      }).expect(201)
    ).body;
    expect(corrected.summary).toMatchObject({
      progressStatus: 'COMPLETED',
      classes: [
        { code: 'A' },
        {
          code: 'B',
          current: {
            restrictions: [
              {
                restrictionType: 'AUTOMATIC_TRANSMISSION_ONLY',
                appliesTo: 'ALL',
              },
            ],
          },
        },
      ],
    });
    const original = corrected.assessments.find(
      (x: { id: string }) => x.id === reassessmentId,
    );
    const correction = corrected.assessments.find(
      (x: { correction: { supersedesAssessmentId: string } | null }) =>
        x.correction?.supersedesAssessmentId === reassessmentId,
    );
    expect(original).toMatchObject({
      status: 'RESULT_RECORDED',
      restrictionDetailsPending: true,
      supersededByAssessmentId: correction.id,
    });
    expect(original.history.map((e: { kind: string }) => e.kind)).toEqual([
      'RESULT_RECORDED',
      'CORRECTED',
    ]);
    expect(correction.correction.reason).toBe('Certificate misread');
    await post(s.owner, `${medical(app.id)}/${reassessmentId}/correct`, {
      requestId: crypto.randomUUID(),
      reason: 'Again',
      assessmentDate: daysAgo(2),
      classResults: [{ applicationVehicleClassId: b, outcome: 'FIT' }],
    })
      .expect(409)
      .expect(({ body }) =>
        expect(body.code).toBe('MEDICAL_RESULT_ALREADY_CORRECTED'),
      );
    expect(
      (
        await http()
          .get(`${medical(app.id)}/${firstId}`)
          .set(bearer(s.owner))
          .expect(200)
      ).body.classResults.map((r: { code: string; outcome: string }) => [
        r.code,
        r.outcome,
      ]),
    ).toEqual([
      ['A', 'FIT'],
      ['B', 'NOT_FIT'],
    ]);

    // A customer's reported condition never creates a restriction.
    const flagged = await open(
      s,
      await customer(s, '199112345913', {
        drivingConditions: [{ type: 'HEARING_IMPAIRMENT' }],
      }),
    );
    const fit = (
      await post(s.owner, `${medical(flagged.id)}/completed`, {
        requestId: crypto.randomUUID(),
        assessmentDate: yesterday(),
        classResults: [
          { applicationVehicleClassId: classId(flagged, 'A'), outcome: 'FIT' },
          { applicationVehicleClassId: classId(flagged, 'B'), outcome: 'FIT' },
        ],
      }).expect(201)
    ).body;
    expect(fit.summary.progressStatus).toBe('COMPLETED');
    expect(fit.assessments[0].restrictions).toEqual([]);
  });

  it('keeps medical records private and inside their application, branch and school', async () => {
    const s = await onboard('DS603');
    const other = await onboard('DS604');
    const instructor = await staff('DS603', s, 'INSTRUCTOR');
    const accountant = await staff('DS603', s, 'ACCOUNTANT');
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
    const kandyDesk = await firstLogin('DS603', 'kandy.desk@school.lk');
    const app = await open(s, await customer(s, '199112345921'), {
      free: true,
    });
    const second = await open(s, await customer(s, '199112345922'));
    const schedule = (token: string, id = app.id) =>
      post(token, medical(id), {
        requestId: crypto.randomUUID(),
        scheduledAt: '2026-12-20T09:30:00+05:30',
      });
    const otherAid = (await schedule(s.owner, second.id).expect(201)).body
      .assessments[0].id as string;

    // Only desk roles see or change medical records; everyone sees the stage.
    for (const token of [instructor, accountant]) {
      await http().get(medical(app.id)).set(bearer(token)).expect(403);
      await schedule(token).expect(403);
      expect(await stageProgress(token, app.id)).toBe('PENDING');
    }
    // Another branch or school can't reach them.
    for (const token of [kandyDesk, other.owner]) {
      await http()
        .get(medical(app.id))
        .set(bearer(token))
        .expect(404)
        .expect(({ body }) => expect(body.code).toBe('APPLICATION_NOT_FOUND'));
      await schedule(token).expect(404);
    }
    // Another application's assessment through this application: not found.
    for (const req of [
      () =>
        http()
          .get(`${medical(app.id)}/${otherAid}`)
          .set(bearer(s.owner)),
      () => post(s.owner, `${medical(app.id)}/${otherAid}/mark-attended`),
      () =>
        post(s.owner, `${medical(app.id)}/${otherAid}/cancel`, { reason: 'x' }),
    ]) {
      await req()
        .expect(404)
        .expect(({ body }) =>
          expect(body.code).toBe('MEDICAL_ASSESSMENT_NOT_FOUND'),
        );
    }

    // NOT_FIT leaves the application open; a closed one is read-only.
    const notFit = (
      await post(s.owner, `${medical(app.id)}/completed`, {
        requestId: crypto.randomUUID(),
        assessmentDate: yesterday(),
        classResults: [
          { applicationVehicleClassId: classId(app, 'A'), outcome: 'NOT_FIT' },
          { applicationVehicleClassId: classId(app, 'B'), outcome: 'NOT_FIT' },
        ],
      }).expect(201)
    ).body;
    expect(notFit.summary.summaryCode).toBe('ACTION_REQUIRED');
    const detail = await http()
      .get(base(app.id))
      .set(bearer(s.owner))
      .expect(200);
    expect(detail.body.application.status).toBe('DRAFT');
    await post(s.owner, `${base(app.id)}/cancel`, {
      reason: 'Customer withdrew',
    }).expect(200);
    await schedule(s.owner)
      .expect(409)
      .expect(({ body }) =>
        expect(body.code).toBe('INVALID_APPLICATION_TRANSITION'),
      );
    await http().get(medical(app.id)).set(bearer(s.owner)).expect(200);

    // A suspended school can't change them.
    await http()
      .post(`/platform/tenants/${s.tenantId}/suspend`)
      .set(bearer(adminToken))
      .send({ reason: 'COMPLIANCE' })
      .expect(200);
    await schedule(s.owner, second.id)
      .expect(403)
      .expect(({ body }) => expect(body.code).toBe('TENANT_SUSPENDED'));
  });

  it('drives the medical stage from results, class amendments, the checklist and guidelines', async () => {
    const s = await onboard('DS605');
    const instructor = await staff('DS605', s, 'INSTRUCTOR');
    const app = await open(s, await customer(s, '199112345931'));
    const [a, b] = [classId(app, 'A'), classId(app, 'B')];

    const medicalStage = async (token = s.owner) =>
      (
        await http()
          .get(`${base(app.id)}/stages`)
          .set(bearer(token))
          .expect(200)
      ).body.items.find(
        (x: { stageType: string }) => x.stageType === 'MEDICAL_ASSESSMENT',
      );
    const certificateItem = async () =>
      (
        await http()
          .get(`${base(app.id)}/documents`)
          .set(bearer(s.owner))
          .expect(200)
      ).body.items.find(
        (x: { documentType: { code: string } | null }) =>
          x.documentType?.code === 'MEDICAL_CERTIFICATE',
      );
    const review = async () =>
      (
        await http()
          .get(`${base(app.id)}/eligibility`)
          .set(bearer(s.owner))
          .expect(200)
      ).body.items as {
        rule: { id: string; code: string };
        scope: { key: string };
        outcome: string;
        fingerprint: string;
        observed: Record<string, unknown> | null;
        requiresAcknowledgement: boolean;
        acknowledgement: { status: string };
      }[];
    const upload = async (
      bytes: Uint8Array,
      contentType: string,
      token = s.owner,
    ) => {
      const res = await http()
        .post('/tenant/files/uploads')
        .set(bearer(token))
        .send({
          purpose: 'APPLICATION_DOCUMENT',
          contentType,
          sizeBytes: bytes.length,
          fileName: 'medical.pdf',
        })
        .expect(201);
      objects.put(res.body.upload.fields.key as string, bytes, contentType);
      return res.body.fileId as string;
    };
    const amend = async (body: object) => {
      const { financialSequence } = (
        await http()
          .get(`${base(app.id)}/financial-summary`)
          .set(bearer(s.owner))
          .expect(200)
      ).body;
      await post(s.owner, `${base(app.id)}/class-amendments`, {
        expectedFinancialSequence: financialSequence,
        reason: 'Customer request',
        price: { unchanged: true },
        ...body,
      }).expect(201);
    };

    // The DMT application date is the guideline's reference date.
    await http()
      .put(`${base(app.id)}/dmt-application-date`)
      .set(bearer(s.owner))
      .send({ date: yesterday() })
      .expect(200);
    // Guidelines acknowledged before any medical result.
    const before = await review();
    const recency = () =>
      before.find((r) => r.rule.code === 'MEDICAL_RECENCY')!;
    expect(recency().outcome).toBe('NOT_YET_APPLICABLE');
    await post(s.owner, `${base(app.id)}/eligibility/acknowledgements`, {
      items: before.map((r) => ({
        ruleId: r.rule.id,
        scopeKey: r.scope.key,
        fingerprint: r.fingerprint,
      })),
    }).expect(200);

    // Collecting the certificate alone does nothing to the stage.
    const item = await certificateItem();
    await http()
      .patch(`${base(app.id)}/documents/${item.id}/collection`)
      .set(bearer(s.owner))
      .send({ collected: true })
      .expect(200);
    expect((await medicalStage()).progressStatus).toBe('PENDING');
    await http()
      .patch(`${base(app.id)}/documents/${item.id}/collection`)
      .set(bearer(s.owner))
      .send({ collected: false, reason: 'Wrong customer' })
      .expect(200);

    // A result doesn't mark the certificate collected unless asked.
    await post(s.owner, `${medical(app.id)}/completed`, {
      requestId: crypto.randomUUID(),
      assessmentDate: daysAgo(220),
      certificateIssuedDate: daysAgo(220),
      classResults: [
        { applicationVehicleClassId: a, outcome: 'FIT' },
        { applicationVehicleClassId: b, outcome: 'FIT' },
      ],
    }).expect(201);
    expect((await certificateItem()).collected).toBeNull();
    // Instructors see progress, not outcomes or certificate details.
    let stage = await medicalStage(instructor);
    expect(stage.progressStatus).toBe('COMPLETED');
    expect(stage.medical).toEqual({
      applicability: 'REQUIRED',
      summaryCode: 'COMPLETED',
      progressStatus: 'COMPLETED',
      requiredClassCount: 2,
      coveredClassCount: 2,
      uncoveredClassCodes: [],
      hasEffectiveRestrictions: false,
      nextAppointmentAt: null,
      detailsHidden: true,
    });
    expect((await medicalStage()).medical).toMatchObject({
      reasons: [],
      certificateTiming: { issuedDate: daysAgo(220) },
    });
    // Only this guideline goes stale, and the old certificate is too old.
    let after = await review();
    expect(
      after
        .filter((r) => r.acknowledgement.status !== 'CURRENT')
        .map((r) => [r.rule.code, r.acknowledgement.status, r.outcome]),
    ).toEqual([['MEDICAL_RECENCY', 'STALE', 'NOT_MET']]);

    // A new certificate, collected and scanned in the same request.
    const firstScan = await upload(PDF_BYTES, 'application/pdf');
    const renewed = (
      await post(s.owner, `${medical(app.id)}/completed`, {
        requestId: crypto.randomUUID(),
        assessmentDate: yesterday(),
        certificateIssuedDate: yesterday(),
        classResults: [
          { applicationVehicleClassId: a, outcome: 'FIT' },
          { applicationVehicleClassId: b, outcome: 'FIT' },
        ],
        documentCollection: { markCollected: true, notes: 'Original seen' },
        certificateFileId: firstScan,
      }).expect(201)
    ).body;
    const renewedId = renewed.summary.classes[0].current.assessmentId;
    const latest = renewed.assessments.find(
      (x: { id: string }) => x.id === renewedId,
    );
    expect(latest.certificate.file.fileId).toBe(firstScan);
    const checklist = await certificateItem();
    expect(checklist).toMatchObject({
      collected: { notes: 'Original seen' },
      file: { fileId: firstScan },
    });
    expect(
      (await review()).find((r) => r.rule.code === 'MEDICAL_RECENCY'),
    ).toMatchObject({ outcome: 'MET', acknowledgement: { status: 'STALE' } });

    // A later scan replaces the checklist copy; the earlier assessment keeps its own.
    const secondScan = await upload(JPEG_BYTES, 'image/jpeg');
    const third = (
      await post(s.owner, `${medical(app.id)}/completed`, {
        requestId: crypto.randomUUID(),
        assessmentDate: yesterday(),
        certificateIssuedDate: yesterday(),
        classResults: [{ applicationVehicleClassId: b, outcome: 'FIT' }],
        certificateFileId: secondScan,
      }).expect(201)
    ).body;
    expect((await certificateItem()).file.fileId).toBe(secondScan);
    expect(
      third.assessments.find((x: { id: string }) => x.id === renewedId)
        .certificate.file.fileId,
    ).toBe(firstScan);
    // Another school's upload is not found; a retried result keeps its scan unused.
    const other = await onboard('DS606');
    const foreign = await upload(PDF_BYTES, 'application/pdf', other.owner);
    await post(s.owner, `${medical(app.id)}/completed`, {
      requestId: crypto.randomUUID(),
      assessmentDate: yesterday(),
      classResults: [{ applicationVehicleClassId: a, outcome: 'FIT' }],
      certificateFileId: foreign,
    })
      .expect(404)
      .expect(({ body }) => expect(body.code).toBe('FILE_NOT_FOUND'));
    const appointment = (
      await post(s.owner, medical(app.id), {
        requestId: crypto.randomUUID(),
        scheduledAt: '2027-01-05T09:00:00+05:30',
      }).expect(201)
    ).body.assessments.find(
      (x: { status: string }) => x.status === 'SCHEDULED',
    );
    const resultBody = (fileId: string) => ({
      assessmentDate: yesterday(),
      certificateIssuedDate: yesterday(),
      classResults: [
        { applicationVehicleClassId: a, outcome: 'FIT' },
        { applicationVehicleClassId: b, outcome: 'FIT' },
      ],
      certificateFileId: fileId,
    });
    const thirdScan = await upload(PDF_BYTES, 'application/pdf');
    await post(
      s.owner,
      `${medical(app.id)}/${appointment.id}/record-result`,
      resultBody(thirdScan),
    ).expect(200);
    const unused = await upload(PDF_BYTES, 'application/pdf');
    await post(
      s.owner,
      `${medical(app.id)}/${appointment.id}/record-result`,
      resultBody(unused),
    )
      .expect(409)
      .expect(({ body }) =>
        expect(body.code).toBe('MEDICAL_RESULT_ALREADY_FINAL'),
      );
    expect(
      (await prisma.storedFile.findUniqueOrThrow({ where: { id: unused } }))
        .status,
    ).toBe('PENDING');

    // A used upload can't be attached again.
    await post(s.owner, `${medical(app.id)}/completed`, {
      requestId: crypto.randomUUID(),
      assessmentDate: yesterday(),
      classResults: [{ applicationVehicleClassId: a, outcome: 'FIT' }],
      certificateFileId: secondScan,
    }).expect(409);

    // An added class is uncovered (nothing copied)...
    await amend({ add: ['A1'] });
    stage = await medicalStage();
    expect(stage.progressStatus).toBe('IN_PROGRESS');
    expect(stage.medical).toMatchObject({
      summaryCode: 'ACTION_REQUIRED',
      reasons: [{ code: 'CLASS_NOT_COVERED', classCodes: ['A1'] }],
      uncoveredClassCodes: ['A1'],
    });
    // ...reported not fit, then withdrawn: the stage completes for A and B.
    const a1 = (
      await http().get(base(app.id)).set(bearer(s.owner)).expect(200)
    ).body.application.vehicleClasses.find(
      (c: { vehicleClass: { code: string } }) => c.vehicleClass.code === 'A1',
    ).id;
    await post(s.owner, `${medical(app.id)}/completed`, {
      requestId: crypto.randomUUID(),
      assessmentDate: yesterday(),
      classResults: [{ applicationVehicleClassId: a1, outcome: 'NOT_FIT' }],
    }).expect(201);
    expect((await medicalStage()).medical.reasons).toEqual([
      { code: 'NOT_FIT_REPORTED', classCodes: ['A1'] },
    ]);
    await amend({ withdraw: ['A1'] });
    stage = await medicalStage();
    expect(stage.progressStatus).toBe('COMPLETED');
    const history = await overview(s.owner, app.id);
    expect(
      history.assessments.some(
        (x: { classResults: { code: string; outcome: string }[] }) =>
          x.classResults.some(
            (r) => r.code === 'A1' && r.outcome === 'NOT_FIT',
          ),
      ),
    ).toBe(true);
    expect(
      history.summary.classes.map((c: { code: string }) => c.code),
    ).toEqual(['A', 'B']);

    // Medical writes never touch money.
    const money = (
      await http()
        .get(`${base(app.id)}/financial-summary`)
        .set(bearer(s.owner))
        .expect(200)
    ).body;
    expect(money.agreedPrice).toBe('25000.00');
    after = await review();
    expect(after.find((r) => r.rule.code === 'MEDICAL_RECENCY')?.outcome).toBe(
      'MET',
    );
  });
});
