import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../../src/app.module.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import {
  PlanLimitCode,
  PlatformRole,
} from '../../src/generated/prisma/enums.js';
import { createTestPrisma, resetDatabase } from '../support/database.js';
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
  grade: 'C',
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

describe('Licence application finances (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let adminToken: string;
  let planPriceId: string;
  let versions: Record<string, string>;
  const http = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

  beforeAll(async () => {
    prisma = createTestPrisma();
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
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

  async function customer(s: School, nic: string): Promise<string> {
    return (
      await http()
        .post('/tenant/customers')
        .set(bearer(s.owner))
        .set('X-Branch-Id', s.mainBranchId)
        .send(person(nic, `P${nic.slice(-3)}`))
        .expect(201)
    ).body.customer.id as string;
  }

  async function draftBody(customerId: string, extra: object = {}) {
    return {
      requestId: crypto.randomUUID(),
      customerId,
      applicationTypeId: await applicationTypeId(prisma, 'FIRST_LIGHT_LICENCE'),
      expectedVersionId: versions.FIRST_LIGHT_LICENCE,
      vehicleClassCodes: ['A', 'B'],
      packagePrice: { amount: '25000', notes: 'A + B, 20 lessons' },
      ...extra,
    };
  }

  const create = (token: string, s: School, body: object) =>
    http()
      .post('/tenant/licence-applications')
      .set(bearer(token))
      .set('X-Branch-Id', s.mainBranchId)
      .send(body);

  const base = (id: string) => `/tenant/licence-applications/${id}`;

  const summary = async (token: string, id: string) =>
    (
      await http()
        .get(`${base(id)}/financial-summary`)
        .set(bearer(token))
        .expect(200)
    ).body;

  const pay = (token: string, id: string, amount: string, requestId?: string) =>
    http()
      .post(`${base(id)}/payments`)
      .set(bearer(token))
      .send({
        requestId: requestId ?? crypto.randomUUID(),
        amount,
        method: 'CASH',
      });

  it('saves a draft only with its agreed price, recording any advance once', async () => {
    const s = await onboard('DS201');
    const desk = await staff('DS201', s, 'FRONT_DESK');
    const [c1, c2, c3] = [
      await customer(s, '199112345671'),
      await customer(s, '199112345672'),
      await customer(s, '199112345673'),
    ];

    // The price is required, exact and explained when free.
    const { packagePrice: _omit, ...noPrice } = await draftBody(c1!);
    await create(desk, s, noPrice).expect(400);
    for (const amount of ['25000.123', '-1', '25,000', '1e4']) {
      await create(
        desk,
        s,
        await draftBody(c1!, { packagePrice: { amount } }),
      ).expect(400);
    }
    await create(
      desk,
      s,
      await draftBody(c1!, { packagePrice: { amount: '0' } }),
    )
      .expect(400)
      .expect(({ body }) =>
        expect(body.code).toBe('PACKAGE_NOTES_REQUIRED_FOR_ZERO_PRICE'),
      );
    await create(
      desk,
      s,
      await draftBody(c1!, {
        advancePayment: { amount: '25000.01', method: 'CASH' },
      }),
    )
      .expect(409)
      .expect(({ body }) =>
        expect(body).toMatchObject({
          code: 'PAYMENT_EXCEEDS_OUTSTANDING',
          details: { outstanding: '25000.00' },
        }),
      );
    expect(await prisma.licenceApplication.count()).toBe(0);

    // No advance: no payment row.
    const unpaid = await create(desk, s, await draftBody(c1!)).expect(201);
    expect(unpaid.body.financialSummary).toEqual({
      currency: 'LKR',
      financialSequence: 1,
      settlement: 'UNPAID',
      originalPrice: '25000.00',
      agreedPrice: '25000.00',
      receipts: '0.00',
      refunds: '0.00',
      netCollected: '0.00',
      waived: '0.00',
      outstanding: '25000.00',
      credit: '0.00',
      hasWaiver: false,
    });
    expect(unpaid.body.advancePayment).toBeNull();
    // The stale-check token is on the application too (it isn't money).
    expect(unpaid.body.application.financialSequence).toBe(1);

    // A partial advance, then a retry of the same request (lost response).
    const partialBody = await draftBody(c2!, {
      advancePayment: {
        amount: '15000',
        method: 'BANK_TRANSFER',
        referenceNumber: 'BOC-7781',
      },
    });
    const partial = await create(desk, s, partialBody).expect(201);
    expect(partial.body.financialSummary).toMatchObject({
      settlement: 'PARTIALLY_PAID',
      netCollected: '15000.00',
      outstanding: '10000.00',
      financialSequence: 2,
    });
    // The receipt number comes back at once, and again on the retry.
    expect(partial.body.advancePayment).toMatchObject({
      type: 'PAYMENT',
      amount: '15000.00',
      method: 'BANK_TRANSFER',
      receiptNumber: 'RCPT-000001',
      referenceNumber: 'BOC-7781',
      recordedBy: { fullName: 'The FRONT_DESK' },
    });
    const retried = await create(desk, s, partialBody).expect(201);
    expect(retried.body.application.id).toBe(partial.body.application.id);
    expect(retried.body.advancePayment.id).toBe(partial.body.advancePayment.id);
    expect(
      await prisma.applicationLedgerEntry.count({ where: { type: 'PAYMENT' } }),
    ).toBe(1);
    // The same request id for another customer is a client bug.
    await create(desk, s, { ...partialBody, customerId: c3 })
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe('REQUEST_ID_REUSED'));

    // Paid in full up front.
    const full = await create(
      desk,
      s,
      await draftBody(c3!, {
        advancePayment: { amount: '25000.00', method: 'CASH' },
      }),
    ).expect(201);
    expect(full.body.financialSummary).toMatchObject({
      settlement: 'SETTLED',
      outstanding: '0.00',
    });

    // Who agreed and who received: the logged-in staff member.
    const history = await http()
      .get(`${base(partial.body.application.id)}/financial-history`)
      .set(bearer(desk))
      .expect(200);
    expect(history.body.items).toEqual([
      expect.objectContaining({
        sequence: 1,
        kind: 'PRICE_AGREED',
        agreedAmount: '25000.00',
        notes: 'A + B, 20 lessons',
        actor: expect.objectContaining({ fullName: 'The FRONT_DESK' }),
        after: expect.objectContaining({ outstanding: '25000.00' }),
      }),
      expect.objectContaining({
        sequence: 2,
        kind: 'PAYMENT',
        amount: '15000.00',
        method: 'BANK_TRANSFER',
        receiptNumber: 'RCPT-000001',
        referenceNumber: 'BOC-7781',
        actor: expect.objectContaining({ fullName: 'The FRONT_DESK' }),
        after: expect.objectContaining({ outstanding: '10000.00' }),
      }),
    ]);
    const audits = await prisma.tenantAuditLog.findMany({
      where: { targetId: partial.body.application.id },
    });
    expect(audits.map((a) => a.action).sort()).toEqual([
      'LICENCE_APPLICATION_CREATED',
      'LICENCE_APPLICATION_PACKAGE_PRICE_AGREED',
      'LICENCE_APPLICATION_PAYMENT_RECORDED',
    ]);
  });

  it('takes instalments, rejects overpayments, and corrects with reversals and refunds', async () => {
    const s = await onboard('DS202');
    const id = (
      await create(
        s.owner,
        s,
        await draftBody(await customer(s, '199212345678')),
      ).expect(201)
    ).body.application.id as string;

    const requestId = crypto.randomUUID();
    const first = await pay(s.owner, id, '15000', requestId).expect(201);
    expect(first.body).toMatchObject({
      entry: {
        type: 'PAYMENT',
        amount: '15000.00',
        receiptNumber: 'RCPT-000001',
      },
      financialSummary: {
        outstanding: '10000.00',
        settlement: 'PARTIALLY_PAID',
      },
    });
    // A retry returns the same receipt; a different payload is refused.
    const again = await pay(s.owner, id, '15000', requestId).expect(201);
    expect(again.body.entry.id).toBe(first.body.entry.id);
    await pay(s.owner, id, '14000', requestId)
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe('REQUEST_ID_REUSED'));

    await pay(s.owner, id, '10000.01')
      .expect(409)
      .expect(({ body }) =>
        expect(body).toMatchObject({
          code: 'PAYMENT_EXCEEDS_OUTSTANDING',
          details: { outstanding: '10000.00' },
        }),
      );
    await pay(s.owner, id, '0').expect(400);
    await pay(s.owner, id, '10.001').expect(400);
    await http()
      .post(`${base(id)}/payments`)
      .set(bearer(s.owner))
      .send({
        requestId: crypto.randomUUID(),
        amount: '100',
        method: 'CASH',
        receivedAt: new Date(Date.now() + 86_400_000).toISOString(),
      })
      .expect(400)
      .expect(({ body }) => expect(body.code).toBe('PAYMENT_DATE_IN_FUTURE'));
    const settled = await pay(s.owner, id, '10000').expect(201);
    expect(settled.body.financialSummary.settlement).toBe('SETTLED');
    await pay(s.owner, id, '1').expect(409);

    // A discount below the amount paid creates credit (no cash event).
    const { financialSequence } = await summary(s.owner, id);
    const revise = (expected: number, amount: string) =>
      http()
        .post(`${base(id)}/package-price-revisions`)
        .set(bearer(s.owner))
        .send({
          expectedFinancialSequence: expected,
          amount,
          reasonCode: 'DISCOUNT',
          notes: 'Loyalty discount',
        });
    await revise(financialSequence - 1, '20000')
      .expect(409)
      .expect(({ body }) =>
        expect(body.code).toBe('APPLICATION_PRICE_REVISION_CONFLICT'),
      );
    const discounted = await revise(financialSequence, '20000').expect(201);
    expect(discounted.body.financialSummary).toMatchObject({
      originalPrice: '25000.00',
      agreedPrice: '20000.00',
      netCollected: '25000.00',
      credit: '5000.00',
      settlement: 'CREDIT_DUE',
    });
    expect(
      await prisma.applicationLedgerEntry.count({
        where: { applicationId: id },
      }),
    ).toBe(2);

    // Refunds return credit only.
    const refund = (amount: string) =>
      http()
        .post(`${base(id)}/refunds`)
        .set(bearer(s.owner))
        .send({
          requestId: crypto.randomUUID(),
          amount,
          method: 'CASH',
          reason: 'Discount refunded',
        });
    await refund('5000.01')
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe('REFUND_EXCEEDS_CREDIT'));
    const refunded = await refund('5000').expect(201);
    expect(refunded.body.financialSummary).toMatchObject({
      netCollected: '20000.00',
      refunds: '5000.00',
      settlement: 'SETTLED',
    });

    // A mistaken refund is reversed once; a reversal is never reversed.
    const reverse = (entryId: string) =>
      http()
        .post(`${base(id)}/ledger-entries/${entryId}/reverse`)
        .set(bearer(s.owner))
        .send({ requestId: crypto.randomUUID(), reason: 'Entered twice' });
    const reversal = await reverse(refunded.body.entry.id).expect(201);
    expect(reversal.body).toMatchObject({
      entry: { type: 'REVERSAL', reversesEntryId: refunded.body.entry.id },
      financialSummary: { credit: '5000.00', settlement: 'CREDIT_DUE' },
    });
    await reverse(refunded.body.entry.id)
      .expect(409)
      .expect(({ body }) =>
        expect(body.code).toBe('LEDGER_ENTRY_ALREADY_REVERSED'),
      );
    await reverse(reversal.body.entry.id)
      .expect(409)
      .expect(({ body }) =>
        expect(body.code).toBe('LEDGER_ENTRY_NOT_REVERSIBLE'),
      );
    await reverse(crypto.randomUUID())
      .expect(404)
      .expect(({ body }) => expect(body.code).toBe('LEDGER_ENTRY_NOT_FOUND'));

    const history = (
      await http()
        .get(`${base(id)}/financial-history`)
        .set(bearer(s.owner))
        .expect(200)
    ).body;
    expect(
      history.items.map(
        (i: {
          kind: string;
          sensitive: boolean;
          after: { outstanding: string; credit: string };
        }) => [i.kind, i.sensitive, i.after.outstanding, i.after.credit],
      ),
    ).toEqual([
      ['PRICE_AGREED', false, '25000.00', '0.00'],
      ['PAYMENT', false, '10000.00', '0.00'],
      ['PAYMENT', false, '0.00', '0.00'],
      ['PRICE_REVISED', true, '0.00', '5000.00'],
      ['REFUND', true, '0.00', '0.00'],
      ['REVERSAL', true, '0.00', '5000.00'],
    ]);
    expect(history.items[3]).toMatchObject({
      previousAmount: '25000.00',
      agreedAmount: '20000.00',
      change: '-5000.00',
      reasonCode: 'DISCOUNT',
    });
  });

  it('amends classes with a confirmed price and keeps the withdrawn class history', async () => {
    const s = await onboard('DS203');
    const created = (
      await create(
        s.owner,
        s,
        await draftBody(await customer(s, '199312345678'), {
          advancePayment: { amount: '15000', method: 'CASH' },
        }),
      ).expect(201)
    ).body.application;
    const id = created.id as string;
    const amend = async (body: object, status = 201) => {
      const { financialSequence } = await summary(s.owner, id);
      return (
        await http()
          .post(`${base(id)}/class-amendments`)
          .set(bearer(s.owner))
          .send({
            expectedFinancialSequence: financialSequence,
            reason: 'Customer request',
            ...body,
          })
          .expect(status)
      ).body;
    };

    // The brief's example: 25,000 for A + B, 15,000 paid, A withdrawn for
    // a 20,000 total → 5,000 due.
    const withdrawn = await amend({
      withdraw: ['A'],
      price: { newAmount: '20000', notes: 'Motorcycle dropped' },
    });
    expect(withdrawn).toMatchObject({
      application: {
        revision: 2,
        scanIdentifier: created.scanIdentifier,
        applicationNumber: created.applicationNumber,
        vehicleClasses: [
          {
            vehicleClass: { code: 'A' },
            status: 'WITHDRAWN',
            withdrawnAt: expect.any(String),
          },
          { vehicleClass: { code: 'B' }, status: 'ACTIVE', withdrawnAt: null },
        ],
      },
      financialSummary: { agreedPrice: '20000.00', outstanding: '5000.00' },
    });

    // An added class raises the price; a change can also keep it.
    await amend({ add: ['B1'], price: { newAmount: '23000' } });
    expect((await summary(s.owner, id)).outstanding).toBe('8000.00');
    await amend({ add: ['A1'], price: { unchanged: true } });
    expect((await summary(s.owner, id)).agreedPrice).toBe('23000.00');

    // Invalid changes leave classes and price untouched.
    const before = await summary(s.owner, id);
    for (const [body, status, code] of [
      [
        { add: ['C'], price: { unchanged: true } },
        400,
        'VEHICLE_CLASS_NOT_ALLOWED_FOR_APPLICATION_TYPE',
      ],
      [
        { add: ['B'], price: { unchanged: true } },
        409,
        'VEHICLE_CLASS_ALREADY_ON_APPLICATION',
      ],
      [
        { withdraw: ['A'], price: { unchanged: true } },
        409,
        'VEHICLE_CLASS_NOT_ON_APPLICATION',
      ],
      [
        { withdraw: ['B', 'B1', 'A1'], price: { newAmount: '0', notes: 'x' } },
        409,
        'APPLICATION_LAST_CLASS_WITHDRAWAL',
      ],
      [
        { add: ['A1'], withdraw: ['A1'], price: { unchanged: true } },
        400,
        'INVALID_CLASS_AMENDMENT',
      ],
      [{ add: ['A'], price: { newAmount: '23000' } }, 400, 'PRICE_UNCHANGED'],
      [
        { add: ['A'], price: { unchanged: true, notes: 'x' } },
        400,
        'INVALID_CLASS_AMENDMENT',
      ],
      [
        { add: ['A'], price: { newAmount: '1', unchanged: true } },
        400,
        'CLASS_AMENDMENT_PRICE_REQUIRED',
      ],
    ] as const) {
      expect((await amend(body, status)).code).toBe(code);
    }
    await amend({ add: ['A'] }, 400);
    await http()
      .post(`${base(id)}/class-amendments`)
      .set(bearer(s.owner))
      .send({
        expectedFinancialSequence: before.financialSequence - 1,
        add: ['A'],
        reason: 'x',
        price: { unchanged: true },
      })
      .expect(409)
      .expect(({ body }) =>
        expect(body.code).toBe('APPLICATION_PRICE_REVISION_CONFLICT'),
      );
    expect(await summary(s.owner, id)).toEqual(before);

    // After activation a withdrawn class can't come back (yet).
    await prisma.licenceApplication.update({
      where: { id },
      data: { status: 'ACTIVE', activatedAt: new Date() },
    });
    expect(
      (await amend({ add: ['A'], price: { unchanged: true } }, 409)).code,
    ).toBe('VEHICLE_CLASS_READD_NOT_SUPPORTED');

    // The history links each amendment and its price revision.
    const items = (
      await http()
        .get(`${base(id)}/financial-history`)
        .set(bearer(s.owner))
        .expect(200)
    ).body.items;
    const amendment = items.find(
      (i: { kind: string; withdrawn?: unknown[] }) =>
        i.kind === 'CLASS_AMENDMENT' && i.withdrawn!.length > 0,
    );
    const revision = items.find(
      (i: { id: string }) => i.id === amendment.priceRevisionId,
    );
    expect(amendment).toMatchObject({
      withdrawn: [expect.objectContaining({ code: 'A' })],
      added: [],
      priceConfirmedUnchanged: false,
    });
    expect(revision).toMatchObject({
      kind: 'PRICE_REVISED',
      reasonCode: 'CLASS_AMENDMENT',
      classAmendmentId: amendment.id,
      previousAmount: '25000.00',
      agreedAmount: '20000.00',
    });
    expect(revision.sequence).toBe(amendment.sequence + 1);
    expect(
      items.find(
        (i: { kind: string; priceConfirmedUnchanged?: boolean }) =>
          i.kind === 'CLASS_AMENDMENT' && i.priceConfirmedUnchanged,
      ),
    ).toMatchObject({ added: [expect.objectContaining({ code: 'A1' })] });

    // Lists show only classes still requested.
    const list = await http()
      .get('/tenant/licence-applications')
      .set(bearer(s.owner))
      .set('X-Branch-Id', s.mainBranchId)
      .expect(200);
    expect(list.body.items[0].vehicleClassCodes).toEqual(['A1', 'B1', 'B']);
  });

  it('closes only when settled (inline waiver at most) and keeps legacy receivables collectable', async () => {
    const s = await onboard('DS204');
    const desk = await staff('DS204', s, 'FRONT_DESK');
    const open = async (nic: string, extra: object = {}) =>
      (
        await create(
          desk,
          s,
          await draftBody(await customer(s, nic), extra),
        ).expect(201)
      ).body.application.id as string;
    const cancel = (id: string, body: object) =>
      http()
        .post(`${base(id)}/cancel`)
        .set(bearer(desk))
        .send({ reason: 'Customer left', ...body });

    // 1) Nothing may stay owed: collect part, waive the rest inline.
    const partial = await open('199412345671', {
      advancePayment: { amount: '15000', method: 'CASH' },
    });
    await cancel(partial, {})
      .expect(409)
      .expect(({ body }) =>
        expect(body).toMatchObject({
          code: 'APPLICATION_OUTSTANDING_BALANCE',
          details: { outstanding: '10000.00', allowed: ['WAIVE_OUTSTANDING'] },
        }),
      );
    // The old "keep as a receivable" / "pending refund" choices are gone.
    await cancel(partial, {
      expectedFinancialSequence: 2,
      financialDisposition: 'KEEP_RECEIVABLE',
      financialReason: 'Will pay next month',
    }).expect(400);
    // A waiver is bound to the reviewed balance and needs a reason.
    await cancel(partial, {
      financialDisposition: 'WAIVE_OUTSTANDING',
      financialReason: 'Written off',
    })
      .expect(409)
      .expect(({ body }) =>
        expect(body.code).toBe('APPLICATION_FINANCIAL_CLOSURE_STALE'),
      );
    await cancel(partial, {
      expectedFinancialSequence: 2,
      financialDisposition: 'WAIVE_OUTSTANDING',
    })
      .expect(400)
      .expect(({ body }) =>
        expect(body.code).toBe('APPLICATION_FINANCIAL_CLOSURE_REASON_REQUIRED'),
      );
    // A payment in between makes the reviewed balance stale.
    await pay(desk, partial, '1000').expect(201);
    await cancel(partial, {
      expectedFinancialSequence: 2,
      financialDisposition: 'WAIVE_OUTSTANDING',
      financialReason: 'Written off',
    }).expect(409);
    const closed = await cancel(partial, {
      expectedFinancialSequence: 3,
      financialDisposition: 'WAIVE_OUTSTANDING',
      financialReason: 'Customer moved abroad',
    }).expect(200);
    expect(closed.body).toMatchObject({
      application: { status: 'CANCELLED' },
      financialSummary: {
        outstanding: '0.00',
        netCollected: '16000.00',
        waived: '9000.00',
        settlement: 'SETTLED',
      },
    });
    const snapshot = await prisma.applicationFinancialClosure.findFirstOrThrow({
      where: { applicationId: partial },
    });
    expect(snapshot).toMatchObject({
      terminalStatus: 'CANCELLED',
      disposition: 'WAIVE_OUTSTANDING',
      reason: 'Customer moved abroad',
    });
    expect(snapshot.outstandingBefore.toFixed(2)).toBe('9000.00');
    expect(snapshot.outstandingAfter.toFixed(2)).toBe('0.00');
    // No price or class changes on a closed case.
    const closedSequence = (await summary(desk, partial)).financialSequence;
    await http()
      .post(`${base(partial)}/package-price-revisions`)
      .set(bearer(desk))
      .send({
        expectedFinancialSequence: closedSequence,
        amount: '1',
        reasonCode: 'CORRECTION',
        notes: 'x',
      })
      .expect(409)
      .expect(({ body }) =>
        expect(body.code).toBe('INVALID_APPLICATION_TRANSITION'),
      );

    // 2) Front desk waives an unpaid draft's balance (with a reason).
    const waived = await open('199412345672');
    const closedWaived = await cancel(waived, {
      expectedFinancialSequence: 1,
      financialDisposition: 'WAIVE_OUTSTANDING',
      financialReason: 'Walked away the same day',
    }).expect(200);
    expect(closedWaived.body.financialSummary).toMatchObject({
      settlement: 'SETTLED',
      waived: '25000.00',
      netCollected: '0.00',
      hasWaiver: true,
    });
    const waiver = await prisma.applicationLedgerEntry.findFirstOrThrow({
      where: { applicationId: waived, type: 'WAIVER' },
    });
    expect(waiver.reason).toBe('Walked away the same day');

    // 3) Credit owed back blocks the closure until it is refunded.
    const credit = await open('199412345673', {
      advancePayment: { amount: '25000', method: 'CASH' },
    });
    const sequence = (await summary(s.owner, credit)).financialSequence;
    await http()
      .post(`${base(credit)}/package-price-revisions`)
      .set(bearer(desk))
      .send({
        expectedFinancialSequence: sequence,
        amount: '20000',
        reasonCode: 'CORRECTION',
        notes: 'Wrong package',
      })
      .expect(201);
    await cancel(credit, { expectedFinancialSequence: sequence + 1 })
      .expect(409)
      .expect(({ body }) =>
        expect(body).toMatchObject({
          code: 'APPLICATION_REFUNDABLE_CREDIT_UNRESOLVED',
          details: { credit: '5000.00' },
        }),
      );
    await http()
      .post(`${base(credit)}/refunds`)
      .set(bearer(desk))
      .send({
        requestId: crypto.randomUUID(),
        amount: '5000',
        method: 'CASH',
        reason: 'Refunded before closing',
      })
      .expect(201)
      .expect(({ body }) =>
        expect(body.financialSummary.settlement).toBe('SETTLED'),
      );
    await cancel(credit, {}).expect(200);

    // 4) A case closed under the old policy keeps its receivable (never
    // rewritten) and can still be collected without reopening.
    const legacy = await open('199412345675', {
      advancePayment: { amount: '15000', method: 'CASH' },
    });
    const revision =
      await prisma.applicationPackagePriceRevision.findFirstOrThrow({
        where: { applicationId: legacy },
      });
    const ownerId = (
      await prisma.tenantUser.findFirstOrThrow({
        where: { tenantId: s.tenantId, role: 'OWNER' },
      })
    ).id;
    await prisma.licenceApplication.update({
      where: { id: legacy },
      data: {
        status: 'CANCELLED',
        finalizedAt: new Date(),
        finalizedByTenantUserId: ownerId,
        finalizationReason: 'Closed before Chunk 16',
      },
    });
    await prisma.applicationFinancialClosure.create({
      data: {
        tenantId: s.tenantId,
        applicationId: legacy,
        sequence: 1000,
        terminalStatus: 'CANCELLED',
        priceRevisionId: revision.id,
        agreedAmount: revision.agreedAmount,
        netCollected: '15000',
        waivedBefore: '0',
        outstandingBefore: '10000',
        creditBefore: '0',
        outstandingAfter: '10000',
        creditAfter: '0',
        disposition: 'KEEP_RECEIVABLE',
        reason: 'Will pay next month',
        closedByTenantUserId: ownerId,
      },
    });
    await pay(desk, legacy, '10000.01').expect(409);
    await pay(desk, legacy, '10000').expect(201);
    expect(await summary(desk, legacy)).toMatchObject({
      settlement: 'SETTLED',
    });
    const kept = await prisma.applicationFinancialClosure.findFirstOrThrow({
      where: { applicationId: legacy },
    });
    expect(kept.disposition).toBe('KEEP_RECEIVABLE');
    expect(kept.outstandingAfter.toFixed(2)).toBe('10000.00');

    // A settled case closes without any financial input.
    const free = await open('199412345674', {
      packagePrice: { amount: '0', notes: 'Staff relative' },
    });
    await cancel(free, {}).expect(200);
    await cancel(free, {}).expect(409);
    expect(
      await prisma.applicationFinancialClosure.count({
        where: { applicationId: free },
      }),
    ).toBe(1);
  });

  it('limits money to staff who handle it, inside the school and branch', async () => {
    const s = await onboard('DS205');
    const instructor = await staff('DS205', s, 'INSTRUCTOR');
    const accountant = await staff('DS205', s, 'ACCOUNTANT');
    const id = (
      await create(
        s.owner,
        s,
        await draftBody(await customer(s, '199512345678')),
      ).expect(201)
    ).body.application.id as string;

    // Instructors see the case, not the money.
    const seen = await http().get(base(id)).set(bearer(instructor)).expect(200);
    expect(seen.body).not.toHaveProperty('financialSummary');
    await http()
      .get(`${base(id)}/financial-summary`)
      .set(bearer(instructor))
      .expect(403);
    await http()
      .get(`${base(id)}/financial-history`)
      .set(bearer(instructor))
      .expect(403);
    await pay(instructor, id, '100').expect(403);
    await create(
      instructor,
      s,
      await draftBody(await customer(s, '199512345679')),
    ).expect(403);

    // Accountants handle money but don't open applications.
    expect((await summary(accountant, id)).outstanding).toBe('25000.00');
    await pay(accountant, id, '5000').expect(201);
    await create(
      accountant,
      s,
      await draftBody(await customer(s, '199512345670')),
    ).expect(403);

    // Another school can't reach it.
    const other = await onboard('DS206');
    await http()
      .get(`${base(id)}/financial-summary`)
      .set(bearer(other.owner))
      .expect(404);
    await pay(other.owner, id, '100').expect(404);
    await http()
      .post(`${base(id)}/class-amendments`)
      .set(bearer(other.owner))
      .send({
        expectedFinancialSequence: 2,
        add: ['B1'],
        reason: 'x',
        price: { unchanged: true },
      })
      .expect(404);

    // Staff of another branch can't reach it either.
    const kandy = (
      await http()
        .post('/tenant/branches')
        .set(bearer(s.owner))
        .send({
          name: 'Kandy',
          address: '5 Peradeniya Road',
          district: 'KANDY',
          phone: '0812223333',
        })
        .expect(201)
    ).body.id as string;
    await http()
      .post(`/tenant/branches/${kandy}/licence`)
      .set(bearer(s.owner))
      .send(GRADE_C_LICENCE)
      .expect(201);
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
    const kandyDesk = await firstLogin('DS205', 'kandy.desk@school.lk');
    await http()
      .get(`${base(id)}/financial-summary`)
      .set(bearer(kandyDesk))
      .expect(404);
    await pay(kandyDesk, id, '100').expect(404);

    // A closed branch's applications: money readable, never changed.
    const kandyBody = await draftBody(await customer(s, '199512345671'));
    const kandyApp = (
      await http()
        .post('/tenant/licence-applications')
        .set(bearer(kandyDesk))
        .set('X-Branch-Id', kandy)
        .send(kandyBody)
        .expect(201)
    ).body.application;
    await http()
      .post(`${base(kandyApp.id)}/cancel`)
      .set(bearer(kandyDesk))
      .send({
        reason: 'Branch closing',
        expectedFinancialSequence: kandyApp.financialSequence,
        financialDisposition: 'WAIVE_OUTSTANDING',
        financialReason: 'Branch closing: written off',
      })
      .expect(200);
    await http()
      .post(`/tenant/branches/${kandy}/close`)
      .set(bearer(s.owner))
      .expect(200);
    expect((await summary(s.owner, kandyApp.id)).waived).toBe('25000.00');
    expect((await pay(s.owner, kandyApp.id, '100').expect(409)).body.code).toBe(
      'BRANCH_CLOSED',
    );

    // A suspended school keeps reading but records nothing.
    await http()
      .post(`/platform/tenants/${s.tenantId}/suspend`)
      .set(bearer(adminToken))
      .send({ reason: 'COMPLIANCE' })
      .expect(200);
    expect((await pay(s.owner, id, '100').expect(403)).body.code).toBe(
      'TENANT_SUSPENDED',
    );
    expect((await summary(s.owner, id)).netCollected).toBe('5000.00');
  });
});
