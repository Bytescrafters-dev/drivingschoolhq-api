import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../../src/app.module.js';
import {
  addCalendarMonths,
  parseIsoDate,
  toIsoDate,
} from '../../src/common/time/calendar-date.js';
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

describe('Learner permits (e2e)', () => {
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
  const P = '/tenant/learner-permits';
  const colombo = (days = 0) =>
    new Date(Date.now() + 5.5 * 3600_000 + days * 86_400_000)
      .toISOString()
      .slice(0, 10);
  const months = (iso: string, n: number) =>
    toIsoDate(addCalendarMonths(parseIsoDate(iso), n));
  const activate = (app: App) =>
    prisma.licenceApplication.update({
      where: { id: app.id },
      data: { status: 'ACTIVE', activatedAt: new Date() },
    });
  const classId = (app: App, code: string) =>
    app.vehicleClasses.find((c) => c.vehicleClass.code === code)!.id;
  const permitsOf = (id: string) => `${base(id)}/learner-permits`;
  const overview = async (token: string, app: App, date?: string) =>
    (
      await http()
        .get(`${permitsOf(app.id)}${date ? `?date=${date}` : ''}`)
        .set(bearer(token))
        .expect(200)
    ).body;
  const row = (o: { classes: { vehicleClassCode: string }[] }, code: string) =>
    o.classes.find((c) => c.vehicleClassCode === code)! as never as {
      coverage: string;
      permitValidity: string;
      recognisedLearnerSinceDate: string | null;
      effectiveExpiryDate: string | null;
      timing: {
        waitingPeriodEndsOn: string | null;
        earliestPracticalTestDate: string | null;
        timingRequirementsMet: boolean | null;
        conditions: string[];
      };
      checks: Record<string, string>;
      practicalTest: { status: string; conditions: { code: string }[] };
    };
  const entitlement = (
    app: App,
    code: string,
    issued: string,
    extra: object = {},
  ) => ({
    applicationVehicleClassId: classId(app, code),
    entitlementIssuedDate: issued,
    ...extra,
  });
  const recordBody = (app: App, issued: string, codes: string[]) => ({
    requestId: crypto.randomUUID(),
    issuanceType: 'INITIAL',
    permitNumber: 'LP/123456',
    issuedDate: issued,
    expiryDate: months(issued, 18),
    issuingOffice: 'Werahera',
    entitlements: codes.map((c) => entitlement(app, c, issued)),
    prerequisiteReconciliation: { reason: 'Passed before joining us' },
  });
  const record = (token: string, app: App, body: object) =>
    http().post(permitsOf(app.id)).set(bearer(token)).send(body);
  const command = (token: string, path: string, body: object) =>
    http().post(`${P}/${path}`).set(bearer(token)).send(body);
  const stageOf = async (token: string, app: App) =>
    (
      await http()
        .get(`${base(app.id)}/stages`)
        .set(bearer(token))
        .expect(200)
    ).body.items.find(
      (x: { stageType: string }) => x.stageType === 'LEARNER_PERMIT',
    );
  const finance = async (token: string, app: App) =>
    (
      await http()
        .get(`${base(app.id)}/financial-summary`)
        .set(bearer(token))
        .expect(200)
    ).body;
  const amend = async (s: School, app: App, body: object) => {
    const { financialSequence } = await finance(s.owner, app);
    await http()
      .post(`${base(app.id)}/class-amendments`)
      .set(bearer(s.owner))
      .send({
        expectedFinancialSequence: financialSequence,
        reason: 'Customer request',
        price: { unchanged: true },
        ...body,
      })
      .expect(201);
  };
  const code =
    (status: number, expected: string) => (res: request.Response) => {
      expect(res.status).toBe(status);
      expect(res.body.code).toBe(expected);
    };

  it('records an initial permit, endorses a later class and times each class separately', async () => {
    const s = await onboard('DS901');
    const app = await open(s, await customer(s, '199112349101'), {
      classes: ['A', 'B', 'B1'],
    });
    await activate(app);
    const issued = colombo(-2);
    const later = colombo(-1);

    // Nothing recorded: the stage is pending and readiness is "missing".
    const empty = await overview(s.owner, app);
    expect(empty.summary).toMatchObject({
      summaryCode: 'NOT_RECORDED',
      progressStatus: 'PENDING',
      requiredClassCount: 3,
    });
    expect(row(empty, 'A').permitValidity).toBe('MISSING');

    // No written pass recorded: a reason is required.
    const { prerequisiteReconciliation: _, ...noReason } = recordBody(
      app,
      issued,
      ['A', 'B'],
    );
    await record(s.owner, app, noReason).expect(
      code(409, 'LEARNER_PERMIT_RECONCILIATION_REQUIRED'),
    );

    // Validation.
    await record(s.owner, app, {
      ...recordBody(app, colombo(2), ['A']),
    }).expect(code(400, 'LEARNER_PERMIT_ISSUE_DATE_IN_FUTURE'));
    await record(s.owner, app, {
      ...recordBody(app, issued, ['A']),
      expiryDate: issued,
    }).expect(code(400, 'LEARNER_PERMIT_INVALID_DATE_RANGE'));
    await record(s.owner, app, {
      ...recordBody(app, issued, ['A', 'A']),
    }).expect(code(400, 'LEARNER_PERMIT_DUPLICATE_CLASS'));
    await record(s.owner, app, {
      ...recordBody(app, issued, []),
    }).expect(400);
    const other = await open(s, await customer(s, '199112349102'));
    await record(s.owner, app, {
      ...recordBody(app, issued, ['A']),
      entitlements: [entitlement(other, 'A', issued)],
    }).expect(code(400, 'LEARNER_PERMIT_CLASS_NOT_IN_APPLICATION'));

    // A + B on the initial permit; the request id makes retries safe.
    const body = recordBody(app, issued, ['A', 'B']);
    const first = (await record(s.owner, app, body).expect(201)).body;
    const replay = (await record(s.owner, app, body).expect(201)).body;
    expect(replay.permitId).toBe(first.permitId);
    expect(first.learnerPermits.permits).toHaveLength(1);
    expect(first.learnerPermits.summary).toMatchObject({
      summaryCode: 'PARTIALLY_COVERED',
      progressStatus: 'IN_PROGRESS',
      coveredClassCount: 2,
      missingClassCodes: ['B1'],
    });
    expect(first.learnerPermits.permits[0]).toMatchObject({
      prerequisiteReconciliationReason: 'Passed before joining us',
      status: 'RECORDED',
      fee: null,
    });
    await record(s.owner, app, {
      ...recordBody(app, issued, ['B1']),
    }).expect(code(409, 'LEARNER_PERMIT_INITIAL_ALREADY_RECORDED'));
    await record(s.owner, app, {
      ...recordBody(app, issued, ['A']),
      issuanceType: 'ADDITIONAL_CLASS',
    }).expect(code(409, 'LEARNER_PERMIT_DUPLICATE_CURRENT_ENTITLEMENT'));

    // B1 endorsed later on the same permit; A and B are unchanged.
    const endorsed = (
      await command(s.owner, `${first.permitId}/entitlements`, {
        entitlements: [entitlement(app, 'B1', later)],
      }).expect(200)
    ).body.learnerPermits;
    expect(endorsed.summary).toMatchObject({
      summaryCode: 'COVERED',
      progressStatus: 'COMPLETED',
      coveredClassCount: 3,
    });
    expect(await stageOf(s.owner, app)).toMatchObject({
      progressStatus: 'COMPLETED',
      learnerPermit: { summaryCode: 'COVERED' },
    });

    // Each class waits from its own learner period (3 months seeded).
    const now = await overview(s.owner, app);
    expect(row(now, 'A')).toMatchObject({
      permitValidity: 'VALID',
      recognisedLearnerSinceDate: issued,
      effectiveExpiryDate: months(issued, 18),
      checks: { permitValidity: 'MET', applicationStatus: 'MET' },
      timing: {
        waitingPeriodEndsOn: months(issued, 3),
        timingRequirementsMet: false,
      },
    });
    expect(row(now, 'B1').timing.waitingPeriodEndsOn).toBe(months(later, 3));
    expect(row(now, 'A').practicalTest.conditions.map((c) => c.code)).toContain(
      'MINIMUM_LEARNER_PERIOD_NOT_MET',
    );

    // A proposed date after A's waiting period but before B1's.
    const proposed = months(issued, 3);
    const readiness = (
      await http()
        .get(`${permitsOf(app.id)}/readiness?date=${proposed}`)
        .set(bearer(s.owner))
        .expect(200)
    ).body;
    expect(row(readiness, 'A').timing).toMatchObject({
      earliestPracticalTestDate: months(issued, 3),
      timingRequirementsMet: true,
    });
    if (months(later, 3) > proposed) {
      expect(row(readiness, 'B1').timing.timingRequirementsMet).toBe(false);
    }
    // After the permit expires the class reads EXPIRED; the stage stays done.
    const expired = await overview(s.owner, app, months(issued, 19));
    expect(row(expired, 'A').permitValidity).toBe('EXPIRED');
    expect(expired.summary.progressStatus).toBe('COMPLETED');
    expect(expired.summary.attention).toContainEqual({
      code: 'EXPIRED',
      classCode: 'A',
    });

    // Audit trail without the permit number.
    const audits = await prisma.tenantAuditLog.findMany({
      where: { tenantId: s.tenantId, action: { startsWith: 'LEARNER_PERMIT' } },
      orderBy: { createdAt: 'asc' },
    });
    expect(audits.map((a) => a.action)).toEqual([
      'LEARNER_PERMIT_RECORDED',
      'LEARNER_PERMIT_PREREQUISITE_RECONCILED',
      'LEARNER_PERMIT_ENTITLEMENT_ADDED',
    ]);
    expect(JSON.stringify(audits)).not.toContain('LP/123456');
  });

  it('replaces permits with confirmed or unconfirmed continuity, and a linked fee', async () => {
    const s = await onboard('DS902');
    const app = await open(s, await customer(s, '199112349201'), {
      classes: ['A', 'B'],
      advance: '10000',
    });
    await activate(app);
    const issued = colombo(-30);
    const first = (
      await record(s.owner, app, recordBody(app, issued, ['A', 'B'])).expect(
        201,
      )
    ).body;

    // No fee for an initial permit.
    await command(s.owner, `${first.permitId}/fee`, {
      amount: '1000',
      expectedFinancialSequence: (await finance(s.owner, app))
        .financialSequence,
    }).expect(code(409, 'LEARNER_PERMIT_FEE_NOT_APPLICABLE'));

    // Continuity is required on subsequent permits.
    const replacedOn = colombo(-1);
    const subsequent = (extra: object) => ({
      requestId: crypto.randomUUID(),
      issuanceType: 'REPLACEMENT',
      scope: 'SELECTED_CLASSES',
      issuedDate: replacedOn,
      expiryDate: months(replacedOn, 18),
      ...extra,
    });
    await command(
      s.owner,
      `${first.permitId}/subsequent`,
      subsequent({ entitlements: [entitlement(app, 'A', replacedOn)] }),
    ).expect(code(400, 'LEARNER_PERMIT_CONTINUITY_REQUIRED'));

    // A failing fee rolls back the replacement (stale finance sequence).
    const { financialSequence } = await finance(s.owner, app);
    await command(
      s.owner,
      `${first.permitId}/subsequent`,
      subsequent({
        entitlements: [
          entitlement(app, 'A', replacedOn, {
            continuity: 'CONTINUED',
            recognisedLearnerSinceDate: issued,
            continuityReference: 'DMT counter confirmation',
          }),
        ],
        priceChange: {
          amount: '1000',
          expectedFinancialSequence: financialSequence + 5,
        },
      }),
    ).expect(409);
    expect(
      (await overview(s.owner, app)).permits.map((p: { id: string }) => p.id),
    ).toEqual([first.permitId]);

    // A replaced with a continued learner period (waiting end kept) + fee.
    const replacement = (
      await command(
        s.owner,
        `${first.permitId}/subsequent`,
        subsequent({
          entitlements: [
            entitlement(app, 'A', replacedOn, {
              continuity: 'CONTINUED',
              recognisedLearnerSinceDate: issued,
              continuityReference: 'DMT counter confirmation',
            }),
          ],
          priceChange: {
            amount: '1000',
            expectedFinancialSequence: financialSequence,
          },
        }),
      ).expect(201)
    ).body;
    expect(replacement.uncoveredClassCodes).toEqual([]);
    // The first permit is followed by a later one: it can't be voided.
    await command(s.owner, `${first.permitId}/void`, {
      reason: 'Mistake',
    }).expect(code(409, 'LEARNER_PERMIT_REPLACEMENT_CONFLICT'));
    // A subsequent permit can't predate the one it follows.
    await command(
      s.owner,
      `${first.permitId}/subsequent`,
      subsequent({
        issuedDate: colombo(-31),
        entitlements: [
          entitlement(app, 'B', colombo(-31), { continuity: 'NEW_PERIOD' }),
        ],
      }),
    ).expect(code(400, 'LEARNER_PERMIT_INVALID_DATE_RANGE'));
    const after = replacement.learnerPermits;
    expect(row(after, 'A')).toMatchObject({
      permitValidity: 'VALID',
      recognisedLearnerSinceDate: issued,
      timing: { waitingPeriodEndsOn: months(issued, 3) },
    });
    // The first permit still covers B.
    expect(
      after.permits.find((p: { id: string }) => p.id === first.permitId),
    ).toMatchObject({ status: 'RECORDED' });
    expect(after.summary.progressStatus).toBe('COMPLETED');
    expect((await finance(s.owner, app)).agreedPrice).toBe('26000.00');
    const replacementPermit = after.permits.find(
      (p: { id: string }) => p.id === replacement.permitId,
    );
    expect(replacementPermit).toMatchObject({
      issuanceType: 'REPLACEMENT',
      previousPermitId: first.permitId,
      fee: expect.objectContaining({ agreedAmount: '26000.00' }),
    });
    // One fee per permit.
    await command(s.owner, `${replacement.permitId}/fee`, {
      amount: '500',
      expectedFinancialSequence: (await finance(s.owner, app))
        .financialSequence,
    }).expect(code(409, 'LEARNER_PERMIT_FEE_ALREADY_RECORDED'));

    // A whole-permit reissue for B with an unconfirmed learner period.
    const reissueBody = {
      ...subsequent({
        entitlements: [
          entitlement(app, 'B', replacedOn, { continuity: 'UNCONFIRMED' }),
        ],
      }),
      issuanceType: 'REISSUE',
      scope: 'WHOLE_PERMIT',
    };
    const reissue = (
      await command(
        s.owner,
        `${first.permitId}/subsequent`,
        reissueBody,
      ).expect(201)
    ).body;
    // A retry that newly asks for a fee is refused (use the fee action).
    await command(s.owner, `${first.permitId}/subsequent`, {
      ...reissueBody,
      priceChange: {
        amount: '500',
        expectedFinancialSequence: (await finance(s.owner, app))
          .financialSequence,
      },
    }).expect(code(409, 'LEARNER_PERMIT_ALREADY_RECORDED'));
    const unconfirmed = row(reissue.learnerPermits, 'B');
    expect(unconfirmed).toMatchObject({
      recognisedLearnerSinceDate: null,
      timing: { earliestPracticalTestDate: null, timingRequirementsMet: null },
    });
    expect(
      reissue.learnerPermits.permits.find(
        (p: { id: string }) => p.id === first.permitId,
      ).status,
    ).toBe('SUPERSEDED');
    // A later fee on the reissue (no fee yet) is accepted once.
    await command(s.owner, `${reissue.permitId}/fee`, {
      amount: '500',
      expectedFinancialSequence: (await finance(s.owner, app))
        .financialSequence,
    }).expect(200);
    expect((await finance(s.owner, app)).agreedPrice).toBe('26500.00');

    // The superseded permit can't be replaced again.
    await command(
      s.owner,
      `${first.permitId}/subsequent`,
      subsequent({
        entitlements: [
          entitlement(app, 'B', replacedOn, { continuity: 'NEW_PERIOD' }),
        ],
      }),
    ).expect(code(409, 'LEARNER_PERMIT_REPLACEMENT_CONFLICT'));

    // Confirming the learner period restores timing.
    const bEntitlement = reissue.learnerPermits.permits
      .find((p: { id: string }) => p.id === reissue.permitId)
      .entitlements.find(
        (e: { applicationVehicleClassId: string }) =>
          e.applicationVehicleClassId === classId(app, 'B'),
      );
    const confirmed = (
      await command(
        s.owner,
        `entitlements/${bEntitlement.id}/confirm-continuity`,
        {
          continuity: 'CONTINUED',
          recognisedLearnerSinceDate: issued,
          reference: 'DMT letter 44',
        },
      ).expect(200)
    ).body.learnerPermits;
    expect(row(confirmed, 'B').timing.waitingPeriodEndsOn).toBe(
      months(issued, 3),
    );
    await command(
      s.owner,
      `entitlements/${bEntitlement.id}/confirm-continuity`,
      {
        continuity: 'NEW_PERIOD',
        reference: 'again',
      },
    ).expect(code(409, 'LEARNER_PERMIT_CONTINUITY_ALREADY_CONFIRMED'));

    // A correction made from the pre-confirmation load is refused.
    const reissued = confirmed.permits.find(
      (p: { id: string }) => p.id === reissue.permitId,
    );
    await command(s.owner, `${reissue.permitId}/correct`, {
      expectedVersion: reissued.version,
      reason: 'Stale screen',
      entitlements: [
        {
          entitlementId: bEntitlement.id,
          expectedVersion: bEntitlement.version,
          continuity: 'NEW_PERIOD',
        },
      ],
    }).expect(code(409, 'CONCURRENT_MODIFICATION'));

    // A replacement can't be voided (correct it instead).
    await command(s.owner, `${replacement.permitId}/void`, {
      reason: 'Mistake',
    }).expect(code(409, 'LEARNER_PERMIT_REPLACEMENT_CONFLICT'));
  });

  it('corrects, records official cancellations, voids and keeps a copy', async () => {
    const s = await onboard('DS903');
    const desk = await staff('DS903', s, 'FRONT_DESK');
    const app = await open(s, await customer(s, '199112349301'), {
      classes: ['A', 'B'],
    });
    await activate(app);
    const issued = colombo(-10);
    const first = (
      await record(desk, app, recordBody(app, issued, ['A', 'B'])).expect(201)
    ).body;
    const permit = first.learnerPermits.permits[0];
    expect(first.learnerPermits.capabilities).toMatchObject({
      canRecord: true,
      canCorrect: false,
    });

    // Corrections need CORRECT and the current version.
    await command(desk, `${first.permitId}/correct`, {
      expectedVersion: permit.version,
      reason: 'Typo',
      permitNumber: 'LP/654321',
    }).expect(403);
    await command(s.owner, `${first.permitId}/correct`, {
      expectedVersion: permit.version + 1,
      reason: 'Typo',
      permitNumber: 'LP/654321',
    }).expect(code(409, 'CONCURRENT_MODIFICATION'));
    const aEntitlement = permit.entitlements.find(
      (e: { applicationVehicleClassId: string }) =>
        e.applicationVehicleClassId === classId(app, 'A'),
    );
    const corrected = (
      await command(s.owner, `${first.permitId}/correct`, {
        expectedVersion: permit.version,
        reason: 'Read the DMT copy again',
        permitNumber: 'LP/654321',
        entitlements: [
          {
            entitlementId: aEntitlement.id,
            expectedVersion: aEntitlement.version,
            entitlementIssuedDate: colombo(-9),
            officialRestrictions: 'Automatic only',
          },
        ],
      }).expect(200)
    ).body.learnerPermits;
    const after = corrected.permits[0];
    expect(after).toMatchObject({ permitNumber: 'LP/654321', version: 2 });
    expect(row(corrected, 'A')).toMatchObject({
      recognisedLearnerSinceDate: colombo(-9),
    });
    expect(
      after.history.filter((h: { kind: string }) => h.kind === 'CORRECTED'),
    ).toHaveLength(2);

    // A copy attached later; downloads are signed URLs.
    const bytes = new TextEncoder().encode('%PDF-1.4 permit');
    const uploaded = await http()
      .post('/tenant/files/uploads')
      .set(bearer(desk))
      .send({
        purpose: 'APPLICATION_DOCUMENT',
        contentType: 'application/pdf',
        sizeBytes: bytes.length,
        fileName: 'permit.pdf',
      })
      .expect(201);
    objects.put(
      uploaded.body.upload.fields.key as string,
      bytes,
      'application/pdf',
    );
    await http()
      .get(`${P}/${first.permitId}/file`)
      .set(bearer(desk))
      .expect(code(404, 'LEARNER_PERMIT_FILE_NOT_FOUND'));
    const attached = (
      await command(desk, `${first.permitId}/file`, {
        fileId: uploaded.body.fileId,
      }).expect(200)
    ).body.learnerPermits.permits[0];
    expect(attached.hasCopy).toBe(true);
    const url = (
      await http()
        .get(`${P}/${first.permitId}/file`)
        .set(bearer(desk))
        .expect(200)
    ).body;
    expect(url.url).toEqual(expect.any(String));

    // An official revocation of A only: A invalidated, coverage drops.
    const revoked = (
      await command(s.owner, `${first.permitId}/record-status-change`, {
        status: 'REVOKED',
        effectiveDate: colombo(-1),
        authorityReference: 'DMT/REV/9',
        reason: 'Revoked by the DMT',
        entitlementIds: [aEntitlement.id],
      }).expect(200)
    ).body.learnerPermits;
    expect(row(revoked, 'A')).toMatchObject({
      permitValidity: 'INVALIDATED',
      coverage: 'INVALIDATED',
    });
    expect(row(revoked, 'B').permitValidity).toBe('VALID');
    expect(revoked.summary.progressStatus).toBe('IN_PROGRESS');
    // Before the effective date A was still valid.
    expect(
      row(await overview(s.owner, app, colombo(-2)), 'A').permitValidity,
    ).toBe('VALID');

    // Voided (entered in error): nothing covers any class any more.
    const voided = (
      await command(s.owner, `${first.permitId}/void`, {
        reason: 'Wrong customer',
      }).expect(200)
    ).body.learnerPermits;
    expect(voided.permits[0].status).toBe('VOIDED');
    expect(voided.summary).toMatchObject({
      progressStatus: 'PENDING',
      coveredClassCount: 0,
    });
    await command(s.owner, `${first.permitId}/void`, {
      reason: 'Again',
    }).expect(code(409, 'LEARNER_PERMIT_NOT_IN_FORCE'));
    // A new initial permit can be recorded after a void.
    await record(desk, app, recordBody(app, issued, ['A', 'B'])).expect(201);
  });

  it('follows class withdrawals and re-adds, and the application status', async () => {
    const s = await onboard('DS904');
    // Draft: recording is allowed and the status never changes.
    const app = await open(s, await customer(s, '199112349401'), {
      classes: ['A', 'B'],
    });
    const issued = colombo(-5);
    await record(s.owner, app, recordBody(app, issued, ['A'])).expect(201);
    const draft = await overview(s.owner, app);
    expect(draft.applicationStatus).toBe('DRAFT');
    expect(row(draft, 'A')).toMatchObject({
      checks: { applicationStatus: 'NOT_MET' },
    });
    expect(
      row(draft, 'A').practicalTest.conditions.map((c) => c.code),
    ).toContain('APPLICATION_NOT_ACTIVE');

    // Withdrawing A: B alone is required, and A can't be recorded.
    await amend(s, app, { withdraw: ['A'] });
    const withdrawn = await overview(s.owner, app);
    expect(withdrawn.summary).toMatchObject({
      requiredClassCount: 1,
      coveredClassCount: 0,
      progressStatus: 'PENDING',
    });
    await record(s.owner, app, {
      ...recordBody(app, issued, ['A']),
      issuanceType: 'ADDITIONAL_CLASS',
    }).expect(code(409, 'LEARNER_PERMIT_CLASS_WITHDRAWN'));

    // Re-added: its earlier entitlement must be reconfirmed.
    await amend(s, app, { add: ['A'] });
    const readded = await overview(s.owner, app);
    expect(row(readded, 'A').coverage).toBe('REVIEW_REQUIRED');
    const entitlementId = readded.permits[0].entitlements[0].id;
    const reconfirmed = (
      await command(s.owner, `entitlements/${entitlementId}/reconfirm`, {
        reason: 'Same permit still held',
      }).expect(200)
    ).body.learnerPermits;
    expect(row(reconfirmed, 'A').coverage).toBe('COVERED');
    await command(s.owner, `entitlements/${entitlementId}/reconfirm`, {
      reason: 'Again',
    }).expect(code(409, 'LEARNER_PERMIT_RECONFIRMATION_NOT_REQUIRED'));

    // On hold: still recordable; closed: refused.
    await prisma.licenceApplication.update({
      where: { id: app.id },
      data: {
        status: 'ON_HOLD',
        activatedAt: new Date(),
        heldAt: new Date(),
        holdReason: 'Travel',
      },
    });
    await record(s.owner, app, {
      ...recordBody(app, issued, ['B']),
      issuanceType: 'ADDITIONAL_CLASS',
    }).expect(201);
    expect((await overview(s.owner, app)).applicationStatus).toBe('ON_HOLD');
    await prisma.licenceApplication.update({
      where: { id: app.id },
      data: {
        status: 'CANCELLED',
        heldAt: null,
        holdReason: null,
        finalizedAt: new Date(),
        finalizedByTenantUserId: (await prisma.tenantUser.findFirstOrThrow({
          where: { tenantId: s.tenantId },
        }))!.id,
      },
    });
    await record(s.owner, app, {
      ...recordBody(app, issued, ['B']),
      issuanceType: 'ADDITIONAL_CLASS',
    }).expect(code(409, 'APPLICATION_NOT_OPEN'));
  });

  it('guards conditional stages, roles, branches and tenants', async () => {
    const s = await onboard('DS905');
    const instructor = await staff('DS905', s, 'INSTRUCTOR');
    const accountant = await staff('DS905', s, 'ACCOUNTANT');

    // Add heavy: conditional until determined; exempt refused once recorded.
    const heavy = await open(s, await customer(s, '199112349501'), {
      type: 'EXTEND_HEAVY_CLASS',
      classes: ['C'],
      existingLicence: {
        classes: [{ vehicleClassCode: 'C1', firstObtainedAt: '2018-01-01' }],
      },
    });
    const issued = colombo(-3);
    await record(s.owner, heavy, recordBody(heavy, issued, ['C'])).expect(
      code(409, 'LEARNER_PERMIT_REQUIREMENT_UNRESOLVED'),
    );
    const stage = await stageOf(s.owner, heavy);
    const determine = (applicability: string) =>
      http()
        .post(`${base(heavy.id)}/stages/${stage.id}/determination`)
        .set(bearer(s.owner))
        .send({ applicability, notes: 'Confirmed with the DMT' });
    await determine('EXEMPT').expect(200);
    await record(s.owner, heavy, recordBody(heavy, issued, ['C'])).expect(
      code(409, 'LEARNER_PERMIT_NOT_APPLICABLE'),
    );
    await determine('REQUIRED').expect(200);
    const heavyPermit = (
      await record(s.owner, heavy, recordBody(heavy, issued, ['C'])).expect(201)
    ).body.permitId;
    await determine('EXEMPT').expect(code(409, 'LEARNER_PERMIT_HAS_RECORDS'));

    // Instructors: only the minimal per-class projection.
    await http().get(permitsOf(heavy.id)).set(bearer(instructor)).expect(403);
    await http().get(`${P}/${heavyPermit}`).set(bearer(instructor)).expect(403);
    const minimal = (
      await http()
        .get(
          `${base(heavy.id)}/vehicle-classes/${classId(heavy, 'C')}/permit-readiness`,
        )
        .set(bearer(instructor))
        .expect(200)
    ).body;
    expect(minimal).toMatchObject({
      vehicleClassCode: 'C',
      permitValidity: 'VALID',
      effectiveExpiryDate: months(issued, 18),
    });
    expect(Object.keys(minimal)).not.toContain('permitId');
    expect(JSON.stringify(minimal)).not.toContain('LP/123456');

    // Accountants read but don't record.
    expect((await overview(accountant, heavy)).capabilities.canRecord).toBe(
      false,
    );
    await record(accountant, heavy, recordBody(heavy, issued, ['C'])).expect(
      403,
    );

    // Another branch's application is invisible to its staff.
    const kandy = await branch(s, 'Kandy');
    const elsewhere = await open(s, await customer(s, '199112349502'), {
      branchId: kandy,
      classes: ['A'],
    });
    const elsewherePermit = (
      await record(
        s.owner,
        elsewhere,
        recordBody(elsewhere, issued, ['A']),
      ).expect(201)
    ).body;
    const desk = await staff('DS905', s, 'FRONT_DESK');
    const manager = await staff('DS905', s, 'BRANCH_MANAGER');
    await http().get(permitsOf(elsewhere.id)).set(bearer(desk)).expect(404);
    await http()
      .get(`${P}/${elsewherePermit.permitId}`)
      .set(bearer(desk))
      .expect(404);
    const elsewhereEntitlement = (await overview(s.owner, elsewhere)).permits[0]
      .entitlements[0];
    for (const [path, body] of [
      [
        `${elsewherePermit.permitId}/entitlements`,
        { entitlements: [entitlement(elsewhere, 'A', issued)] },
      ],
      [`${elsewherePermit.permitId}/void`, { reason: 'x' }],
      [
        `${elsewherePermit.permitId}/correct`,
        { expectedVersion: 1, reason: 'x', notes: 'y' },
      ],
      [
        `${elsewherePermit.permitId}/record-status-change`,
        { status: 'CANCELLED', reason: 'x' },
      ],
      [
        `${elsewherePermit.permitId}/fee`,
        { amount: '100', expectedFinancialSequence: 0 },
      ],
      [
        `entitlements/${elsewhereEntitlement.id}/confirm-continuity`,
        { continuity: 'NEW_PERIOD', reference: 'x' },
      ],
      [`entitlements/${elsewhereEntitlement.id}/reconfirm`, { reason: 'x' }],
    ] as const) {
      // Desk lacks CORRECT / PRICE_REVISE for some: use the branch manager.
      await command(manager, path, body).expect(404);
    }
    await http()
      .get(`${P}/${elsewherePermit.permitId}/file`)
      .set(bearer(manager))
      .expect(404);

    // Another tenant sees nothing.
    const t = await onboard('DS906');
    await http().get(permitsOf(heavy.id)).set(bearer(t.owner)).expect(404);
    await http().get(`${P}/${heavyPermit}`).set(bearer(t.owner)).expect(404);
    await http()
      .get(`${P}/${heavyPermit}/file`)
      .set(bearer(t.owner))
      .expect(404);
    await command(t.owner, `${heavyPermit}/void`, { reason: 'x' }).expect(404);
    const entitlementId = (await overview(s.owner, heavy)).permits[0]
      .entitlements[0].id;
    await command(t.owner, `entitlements/${entitlementId}/reconfirm`, {
      reason: 'x',
    }).expect(404);
  });
});
