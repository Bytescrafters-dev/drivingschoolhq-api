import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../../src/app.module.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import {
  PlanLimitCode,
  PlatformRole,
} from '../../src/generated/prisma/enums.js';
import {
  businessToday,
  toIsoDate,
} from '../../src/common/time/calendar-date.js';
import { createTestPrisma, resetDatabase } from '../support/database.js';
import { createPlatformAdmin } from '../support/platform-fixtures.js';
import {
  createPlanPrice,
  createPricePlan,
} from '../support/tenancy-fixtures.js';

const ADMIN_PASSWORD = 'Fixture-Password-1';
const TEMP = 'Owner-Temp-Pass-1';
const REAL = 'Owner-Real-Pass-1';
const STAFF_TEMP = 'Staff-Temp-Pass-1';
const STAFF_REAL = 'Staff-Real-Pass-1';

const CAR = {
  registrationNumber: 'CAA-3250',
  vehicleClass: 'B',
  make: 'Toyota',
  model: 'Vitz',
  initialOdometerKm: 50_000,
};

interface Person {
  id: string;
  token: string;
}

/** A business calendar date (Asia/Colombo) `days` from today, YYYY-MM-DD. */
function day(days: number): string {
  return toIsoDate(
    new Date(businessToday(new Date()).getTime() + days * 86_400_000),
  );
}

describe('Vehicle training certificates (e2e)', () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let adminToken: string;
  let planPriceId: string;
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
      PlanLimitCode.MAX_VEHICLES,
    ]) {
      await prisma.planLimit.create({
        data: { planId: plan.id, code, value: null },
      });
    }
  });

  function login(dsCode: string, email: string, password: string) {
    return http().post('/tenant/auth/login').send({ dsCode, email, password });
  }

  async function firstLogin(
    dsCode: string,
    email: string,
    temp: string,
    real: string,
  ): Promise<Person> {
    const first = await login(dsCode, email, temp).expect(200);
    await http()
      .post('/tenant/auth/change-password')
      .set(bearer(first.body.accessToken))
      .send({ currentPassword: temp, newPassword: real })
      .expect(204);
    const token = (await login(dsCode, email, real).expect(200)).body
      .accessToken as string;
    const me = await http().get('/tenant/auth/me').set(bearer(token));
    return { id: me.body.user.id as string, token };
  }

  /** A school with a Grade C Main Branch and one car at 50,000 km. */
  async function school(dsCode: string) {
    await http()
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
    const owner = await firstLogin(dsCode, 'owner@school.lk', TEMP, REAL);
    const me = await http().get('/tenant/auth/me').set(bearer(owner.token));
    const mainBranchId = me.body.user.defaultBranchId as string;
    await http()
      .post(`/tenant/branches/${mainBranchId}/licence`)
      .set(bearer(owner.token))
      .send({
        licenceNumber: 'DS/WP/0042',
        grade: 'C',
        issuedOn: '2026-01-15',
        expiresOn: '2028-01-14',
      })
      .expect(201);
    const vehicleId = (
      await http()
        .post('/tenant/vehicles')
        .set(bearer(owner.token))
        .set('X-Branch-Id', mainBranchId)
        .send(CAR)
        .expect(201)
    ).body.id as string;
    return { owner, mainBranchId, vehicleId };
  }

  async function staff(
    ownerToken: string,
    email: string,
    role: string,
    branchId: string,
    dsCode = 'DS1',
  ): Promise<Person> {
    await http()
      .post('/tenant/staff')
      .set(bearer(ownerToken))
      .send({
        fullName: 'Desk Clerk',
        temporaryPassword: STAFF_TEMP,
        email,
        role,
        branchAccess: 'SELECTED',
        branchIds: [branchId],
        defaultBranchId: branchId,
      })
      .expect(201);
    return firstLogin(dsCode, email, STAFF_TEMP, STAFF_REAL);
  }

  const certificates = (vehicleId: string) =>
    `/tenant/vehicles/${vehicleId}/training-certificates`;
  const code =
    (status: number, expected: string) => (res: request.Response) => {
      expect(res.status).toBe(status);
      expect(res.body.code).toBe(expected);
    };
  const record = (token: string, vehicleId: string, body: object) =>
    http()
      .post(certificates(vehicleId))
      .set(bearer(token))
      .send({ requestId: crypto.randomUUID(), ...body });

  async function addBranch(token: string, name: string): Promise<string> {
    const id = (
      await http()
        .post('/tenant/branches')
        .set(bearer(token))
        .send({
          name,
          address: '5 Peradeniya Road',
          district: 'KANDY',
          phone: '0812223333',
        })
        .expect(201)
    ).body.id as string;
    // A Grade C licence so the branch serves class B (loans need it).
    await http()
      .post(`/tenant/branches/${id}/licence`)
      .set(bearer(token))
      .send({
        licenceNumber: `DS/CP/${name}`,
        grade: 'C',
        issuedOn: '2026-01-15',
        expiresOn: '2028-01-14',
      })
      .expect(201);
    return id;
  }

  it('records, renews early, corrects and voids certificates with history and a derived status', async () => {
    const { owner, mainBranchId, vehicleId } = await school('DS1');
    const desk = await staff(
      owner.token,
      'desk@school.lk',
      'FRONT_DESK',
      mainBranchId,
    );

    // Existing vehicles simply have nothing recorded.
    const fresh = await http()
      .get(`/tenant/vehicles/${vehicleId}`)
      .set(bearer(desk.token))
      .expect(200);
    expect(fresh.body.trainingVehicleCertificate).toEqual({
      status: 'NOT_RECORDED',
      currentCertificate: null,
      daysUntilExpiry: null,
      lastExpiredOn: null,
    });
    // Front desk records and corrects; voiding is for managers.
    expect(fresh.body).toMatchObject({
      canRecordTrainingCertificate: true,
      canVoidTrainingCertificate: false,
    });

    // Validation: dates, unknown or forged fields.
    await record(desk.token, vehicleId, {
      issuedDate: day(1),
      expiryDate: day(366),
    }).expect(code(400, 'TRAINING_CERTIFICATE_ISSUED_IN_FUTURE'));
    await record(desk.token, vehicleId, {
      issuedDate: day(0),
      expiryDate: day(-1),
    }).expect(code(400, 'TRAINING_CERTIFICATE_EXPIRY_BEFORE_ISSUE'));
    await record(desk.token, vehicleId, {
      inspectionDate: day(1),
      issuedDate: day(0),
      expiryDate: day(364),
    }).expect(code(400, 'TRAINING_CERTIFICATE_INSPECTION_AFTER_ISSUE'));
    await record(desk.token, vehicleId, {
      issuedDate: '2026-02-30',
      expiryDate: day(364),
    }).expect(code(400, 'INVALID_DATE'));
    for (const forged of [
      { status: 'VALID' },
      { fileId: crypto.randomUUID() },
      { recordedByTenantUserId: owner.id },
    ]) {
      await record(desk.token, vehicleId, {
        issuedDate: day(0),
        expiryDate: day(364),
        ...forged,
      }).expect(400);
    }
    expect(await prisma.vehicleTrainingCertificate.count()).toBe(0);

    // A historical (already expired) certificate.
    const requestId = crypto.randomUUID();
    const historical = {
      requestId,
      certificateNumber: ' DMT-001 ',
      inspectionDate: day(-400),
      issuedDate: day(-395),
      expiryDate: day(-31),
      notes: 'From the old file',
    };
    const first = await http()
      .post(certificates(vehicleId))
      .set(bearer(desk.token))
      .send(historical)
      .expect(201);
    expect(first.body).toMatchObject({
      replayed: false,
      certificate: {
        certificateNumber: 'DMT-001',
        issuedDate: day(-395),
        expiryDate: day(-31),
        recordStatus: 'RECORDED',
        version: 1,
        recordedBy: { id: desk.id, fullName: 'Desk Clerk' },
      },
      trainingVehicleCertificate: {
        status: 'EXPIRED',
        currentCertificate: null,
        lastExpiredOn: day(-31),
      },
    });
    // A retry returns the same record; reusing the id for other data is refused.
    await http()
      .post(certificates(vehicleId))
      .set(bearer(desk.token))
      .send(historical)
      .expect(201)
      .expect(({ body }) => {
        expect(body.replayed).toBe(true);
        expect(body.certificate.id).toBe(first.body.certificate.id);
      });
    await http()
      .post(certificates(vehicleId))
      .set(bearer(desk.token))
      .send({ ...historical, expiryDate: day(-30) })
      .expect(code(409, 'REQUEST_ID_REUSED'));
    expect(await prisma.vehicleTrainingCertificate.count()).toBe(1);
    expect(
      await prisma.tenantAuditLog.findFirstOrThrow({
        where: { action: 'VEHICLE_TRAINING_CERTIFICATE_RECORDED' },
      }),
    ).toMatchObject({
      targetType: 'VEHICLE',
      targetId: vehicleId,
      branchId: mainBranchId,
      actorTenantUserId: desk.id,
    });

    // The current certificate: expiring within 30 days (a renewal).
    const current = await record(desk.token, vehicleId, {
      certificateNumber: 'DMT-002',
      issuedDate: day(-345),
      expiryDate: day(20),
    }).expect(201);
    expect(current.body.trainingVehicleCertificate).toMatchObject({
      status: 'EXPIRING_SOON',
      currentCertificate: {
        id: current.body.certificate.id,
        certificateNumber: 'DMT-002',
      },
      daysUntilExpiry: 20,
      lastExpiredOn: day(-31),
    });
    expect(
      await prisma.tenantAuditLog.count({
        where: { action: 'VEHICLE_TRAINING_CERTIFICATE_RENEWED' },
      }),
    ).toBe(1);

    // An early renewal overlaps the old one and becomes effective.
    const renewal = await record(desk.token, vehicleId, {
      issuedDate: day(0),
      expiryDate: day(364),
    }).expect(201);
    const renewalId = renewal.body.certificate.id as string;
    expect(renewal.body.trainingVehicleCertificate).toMatchObject({
      status: 'VALID',
      currentCertificate: { id: renewalId, certificateNumber: null },
      daysUntilExpiry: 364,
    });
    const detail = await http()
      .get(`/tenant/vehicles/${vehicleId}`)
      .set(bearer(desk.token))
      .expect(200);
    expect(detail.body.trainingVehicleCertificate.status).toBe('VALID');
    // Informational only: no readiness warning, still usable.
    expect(detail.body.readiness.usable).toBe(true);
    expect(JSON.stringify(detail.body.readiness)).not.toMatch(/CERTIFICATE/);

    // History: newest issue first, paged; nothing was overwritten.
    const history = await http()
      .get(certificates(vehicleId))
      .set(bearer(desk.token))
      .query({ pageSize: 2 })
      .expect(200);
    expect(history.body).toMatchObject({
      total: 3,
      page: 1,
      pageSize: 2,
      trainingVehicleCertificate: { status: 'VALID' },
    });
    expect(
      history.body.items.map((c: { issuedDate: string }) => c.issuedDate),
    ).toEqual([day(0), day(-345)]);

    // Correction: stale version refused; a real change is audited.
    await http()
      .post(`${certificates(vehicleId)}/${renewalId}/correct`)
      .set(bearer(desk.token))
      .send({ expectedVersion: 2, reason: 'Typo', expiryDate: day(10) })
      .expect(code(409, 'TRAINING_CERTIFICATE_STALE_VERSION'));
    await http()
      .post(`${certificates(vehicleId)}/${renewalId}/correct`)
      .set(bearer(desk.token))
      .send({ expectedVersion: 1, reason: 'Typo', issuedDate: day(1) })
      .expect(code(400, 'TRAINING_CERTIFICATE_ISSUED_IN_FUTURE'));
    const corrected = await http()
      .post(`${certificates(vehicleId)}/${renewalId}/correct`)
      .set(bearer(desk.token))
      .send({
        expectedVersion: 1,
        reason: 'Typo in expiry',
        expiryDate: day(10),
        certificateNumber: 'DMT-003',
      })
      .expect(200);
    expect(corrected.body).toMatchObject({
      certificate: {
        version: 2,
        expiryDate: day(10),
        certificateNumber: 'DMT-003',
      },
      trainingVehicleCertificate: {
        status: 'EXPIRING_SOON',
        daysUntilExpiry: 10,
      },
    });
    expect(
      (
        await prisma.tenantAuditLog.findFirstOrThrow({
          where: { action: 'VEHICLE_TRAINING_CERTIFICATE_CORRECTED' },
        })
      ).metadata,
    ).toMatchObject({
      certificateId: renewalId,
      reason: 'Typo in expiry',
      changes: {
        certificateNumber: { from: null, to: 'DMT-003' },
        expiryDate: { from: day(364), to: day(10) },
      },
    });

    // Required dates can't be cleared; optional fields can.
    await http()
      .post(`${certificates(vehicleId)}/${renewalId}/correct`)
      .set(bearer(desk.token))
      .send({ expectedVersion: 2, reason: 'x', issuedDate: null })
      .expect(400);
    const cleared = await http()
      .post(`${certificates(vehicleId)}/${renewalId}/correct`)
      .set(bearer(desk.token))
      .send({
        expectedVersion: 2,
        reason: 'No number printed',
        certificateNumber: null,
      })
      .expect(200);
    expect(cleared.body.certificate).toMatchObject({
      version: 3,
      certificateNumber: null,
    });
    // An unchanged correction is a no-op: same version, no audit entry.
    await http()
      .post(`${certificates(vehicleId)}/${renewalId}/correct`)
      .set(bearer(desk.token))
      .send({
        expectedVersion: 3,
        reason: 'Same',
        expiryDate: day(10),
        notes: null,
      })
      .expect(200)
      .expect(({ body }) => expect(body.certificate.version).toBe(3));
    expect(
      await prisma.tenantAuditLog.count({
        where: { action: 'VEHICLE_TRAINING_CERTIFICATE_CORRECTED' },
      }),
    ).toBe(2);

    // Void needs VEHICLES_MANAGE; the older record is effective again.
    await http()
      .post(`${certificates(vehicleId)}/${renewalId}/void`)
      .set(bearer(desk.token))
      .send({ reason: 'Wrong vehicle' })
      .expect(403);
    const voided = await http()
      .post(`${certificates(vehicleId)}/${renewalId}/void`)
      .set(bearer(owner.token))
      .send({ reason: 'Wrong vehicle' })
      .expect(200);
    expect(voided.body).toMatchObject({
      certificate: {
        recordStatus: 'VOIDED',
        voidReason: 'Wrong vehicle',
        voidedBy: { id: owner.id },
      },
      trainingVehicleCertificate: {
        status: 'EXPIRING_SOON',
        currentCertificate: { id: current.body.certificate.id },
        daysUntilExpiry: 20,
      },
    });
    await http()
      .post(`${certificates(vehicleId)}/${renewalId}/void`)
      .set(bearer(owner.token))
      .send({ reason: 'again' })
      .expect(code(409, 'TRAINING_CERTIFICATE_VOIDED'));
    await http()
      .post(`${certificates(vehicleId)}/${renewalId}/correct`)
      .set(bearer(owner.token))
      .send({ expectedVersion: 2, reason: 'x', notes: 'x' })
      .expect(code(409, 'TRAINING_CERTIFICATE_VOIDED'));
    // Voided records stay in the history.
    await http()
      .get(certificates(vehicleId))
      .set(bearer(desk.token))
      .expect(200)
      .expect(({ body }) => {
        expect(body.total).toBe(3);
        expect(body.items[0]).toMatchObject({
          id: renewalId,
          recordStatus: 'VOIDED',
        });
      });
  });

  it('filters the branch fleet by certificate status and expiry', async () => {
    const { owner, mainBranchId, vehicleId: valid } = await school('DS1');
    const add = async (registrationNumber: string) =>
      (
        await http()
          .post('/tenant/vehicles')
          .set(bearer(owner.token))
          .set('X-Branch-Id', mainBranchId)
          .send({ ...CAR, registrationNumber })
          .expect(201)
      ).body.id as string;
    const expiring = await add('CAB-1001');
    const expired = await add('CAB-1002');
    const missing = await add('CAB-1003');
    await record(owner.token, valid, {
      issuedDate: day(-10),
      expiryDate: day(300),
    }).expect(201);
    await record(owner.token, expiring, {
      issuedDate: day(-300),
      expiryDate: day(0),
    }).expect(201);
    await record(owner.token, expired, {
      issuedDate: day(-400),
      expiryDate: day(-1),
    }).expect(201);
    // A voided record counts as nothing recorded.
    const mistake = await record(owner.token, missing, {
      issuedDate: day(-5),
      expiryDate: day(300),
    }).expect(201);
    await http()
      .post(`${certificates(missing)}/${mistake.body.certificate.id}/void`)
      .set(bearer(owner.token))
      .send({ reason: 'Entered in error' })
      .expect(200);

    const ids = async (query: Record<string, string>) => {
      const res = await http()
        .get('/tenant/vehicles')
        .set(bearer(owner.token))
        .set('X-Branch-Id', mainBranchId)
        .query(query)
        .expect(200);
      return (res.body.items as { id: string }[]).map((v) => v.id).sort();
    };
    expect(await ids({ certificateStatus: 'VALID' })).toEqual([valid]);
    expect(await ids({ certificateStatus: 'EXPIRING_SOON' })).toEqual([
      expiring,
    ]);
    expect(await ids({ certificateStatus: 'EXPIRED' })).toEqual([expired]);
    expect(await ids({ certificateStatus: 'NOT_RECORDED' })).toEqual([missing]);
    expect(await ids({ certificateExpiresBy: day(30) })).toEqual([expiring]);
    expect(await ids({ certificateExpiresBy: day(400) })).toEqual(
      [valid, expiring].sort(),
    );
    expect(
      await ids({ certificateStatus: 'VALID', certificateExpiresBy: day(30) }),
    ).toEqual([]);
    expect(await ids({})).toHaveLength(4);

    // Filters stay inside the working branch (the SQL spans the tenant).
    const kandyId = await addBranch(owner.token, 'Kandy');
    const kandyCar = (
      await http()
        .post('/tenant/vehicles')
        .set(bearer(owner.token))
        .set('X-Branch-Id', kandyId)
        .send({ ...CAR, registrationNumber: 'CAB-3001' })
        .expect(201)
    ).body.id as string;
    await record(owner.token, kandyCar, {
      issuedDate: day(-10),
      expiryDate: day(300),
    }).expect(201);
    expect(await ids({ certificateStatus: 'VALID' })).toEqual([valid]);
    const filtered = await http()
      .get('/tenant/vehicles')
      .set(bearer(owner.token))
      .set('X-Branch-Id', mainBranchId)
      .query({ certificateStatus: 'VALID' })
      .expect(200);
    expect(filtered.body).toMatchObject({
      total: 1,
      classes: [{ code: 'B', count: 1 }],
    });
    const kandyManager = await staff(
      owner.token,
      'kandy@school.lk',
      'BRANCH_MANAGER',
      kandyId,
    );
    const kandyList = await http()
      .get('/tenant/vehicles')
      .set(bearer(kandyManager.token))
      .set('X-Branch-Id', kandyId)
      .query({ certificateExpiresBy: day(400) })
      .expect(200);
    expect(kandyList.body.items.map((v: { id: string }) => v.id)).toEqual([
      kandyCar,
    ]);
    // certificateExpiresBy needs a current certificate.
    for (const certificateStatus of ['EXPIRED', 'NOT_RECORDED']) {
      await http()
        .get('/tenant/vehicles')
        .set(bearer(owner.token))
        .set('X-Branch-Id', mainBranchId)
        .query({ certificateStatus, certificateExpiresBy: day(30) })
        .expect(code(400, 'CERTIFICATE_FILTER_CONFLICT'));
    }
    const list = await http()
      .get('/tenant/vehicles')
      .set(bearer(owner.token))
      .set('X-Branch-Id', mainBranchId)
      .query({ certificateStatus: 'EXPIRING_SOON' })
      .expect(200);
    expect(list.body.items[0].trainingVehicleCertificate).toMatchObject({
      status: 'EXPIRING_SOON',
      daysUntilExpiry: 0,
    });
    await http()
      .get('/tenant/vehicles')
      .set(bearer(owner.token))
      .set('X-Branch-Id', mainBranchId)
      .query({ certificateStatus: 'UPCOMING' })
      .expect(400);
  });

  it('keeps certificates to the home branch of reachable, non-retired school vehicles and never gates other work', async () => {
    const { owner, mainBranchId, vehicleId } = await school('DS1');
    const kandyId = await addBranch(owner.token, 'Kandy');
    const kandyManager = await staff(
      owner.token,
      'manager@school.lk',
      'BRANCH_MANAGER',
      kandyId,
    );
    const valid = { issuedDate: day(-400), expiryDate: day(-1) };
    const recorded = await record(owner.token, vehicleId, valid).expect(201);
    const certificateId = recorded.body.certificate.id as string;

    // Another branch: not visible; another school: not visible.
    await http()
      .get(certificates(vehicleId))
      .set(bearer(kandyManager.token))
      .expect(404);
    await record(kandyManager.token, vehicleId, valid).expect(
      code(404, 'VEHICLE_NOT_FOUND'),
    );
    const other = await school('DS2');
    await http()
      .get(certificates(vehicleId))
      .set(bearer(other.owner.token))
      .expect(404);
    await record(other.owner.token, vehicleId, valid).expect(404);
    await http()
      .post(`${certificates(vehicleId)}/${certificateId}/void`)
      .set(bearer(other.owner.token))
      .send({ reason: 'x' })
      .expect(404);
    // A certificate id under another vehicle of the same school: 404.
    await http()
      .post(`${certificates(other.vehicleId)}/${certificateId}/correct`)
      .set(bearer(other.owner.token))
      .send({ expectedVersion: 1, reason: 'x', notes: 'x' })
      .expect(code(404, 'TRAINING_CERTIFICATE_NOT_FOUND'));
    const second = (
      await http()
        .post('/tenant/vehicles')
        .set(bearer(owner.token))
        .set('X-Branch-Id', mainBranchId)
        .send({ ...CAR, registrationNumber: 'CAB-2001' })
        .expect(201)
    ).body.id as string;
    await http()
      .post(`${certificates(second)}/${certificateId}/correct`)
      .set(bearer(owner.token))
      .send({ expectedVersion: 1, reason: 'x', notes: 'x' })
      .expect(code(404, 'TRAINING_CERTIFICATE_NOT_FOUND'));

    // Expired or missing certificates gate nothing: the loan books as usual.
    const loan = await http()
      .post(`/tenant/vehicles/${vehicleId}/loans`)
      .set(bearer(owner.token))
      .send({
        branchId: kandyId,
        startsAt: new Date(Date.now() + 3_600_000).toISOString(),
        endsAt: new Date(Date.now() + 48 * 3_600_000).toISOString(),
      })
      .expect(201);
    // The borrowing branch sees the vehicle and its history, but can't write.
    await http()
      .get(`/tenant/vehicles/${vehicleId}`)
      .set(bearer(kandyManager.token))
      .expect(200)
      .expect(({ body }) =>
        expect(body).toMatchObject({
          canRecordTrainingCertificate: false,
          canVoidTrainingCertificate: false,
        }),
      );
    await http()
      .get(certificates(vehicleId))
      .set(bearer(kandyManager.token))
      .expect(200)
      .expect(({ body }) => expect(body.total).toBe(1));
    const borrowed = await record(kandyManager.token, vehicleId, {
      issuedDate: day(0),
      expiryDate: day(364),
    });
    expect(borrowed.status).toBe(403);
    expect(borrowed.body.code).toBe('VEHICLE_HOME_BRANCH_ONLY');
    await http()
      .post(`/tenant/vehicle-loans/${loan.body.id}/cancel`)
      .set(bearer(owner.token))
      .send({ reason: 'Not needed' });

    // Outside (rented-in) vehicles hold no certificates.
    const rental = await http()
      .post('/tenant/vehicle-rentals-in')
      .set(bearer(owner.token))
      .set('X-Branch-Id', mainBranchId)
      .send({
        vehicle: {
          registrationNumber: 'NB-1234',
          vehicleClass: 'B',
          make: 'Toyota',
          model: 'HiAce',
        },
        provider: 'XYZ Transport',
        providerContact: '0112223344',
        startsAt: new Date(Date.now() + 3_600_000).toISOString(),
        endsAt: new Date(Date.now() + 49 * 3_600_000).toISOString(),
        rateType: 'PER_DAY',
        rateAmount: '8000',
      })
      .expect(201);
    const busId = rental.body.vehicle.id as string;
    await record(owner.token, busId, {
      issuedDate: day(0),
      expiryDate: day(364),
    }).expect(code(409, 'VEHICLE_NOT_TENANT_OWNED'));
    await http()
      .get(certificates(busId))
      .set(bearer(owner.token))
      .expect(200)
      .expect(({ body }) =>
        expect(body).toMatchObject({
          trainingVehicleCertificate: null,
          items: [],
          total: 0,
        }),
      );
    await http()
      .get(`/tenant/vehicles/${busId}`)
      .set(bearer(owner.token))
      .expect(200)
      .expect(({ body }) => expect(body.trainingVehicleCertificate).toBeNull());

    // Retired vehicles are read-only.
    await http()
      .post(`/tenant/vehicles/${vehicleId}/retire`)
      .set(bearer(owner.token))
      .expect(200);
    await record(owner.token, vehicleId, {
      issuedDate: day(0),
      expiryDate: day(364),
    }).expect(code(409, 'VEHICLE_RETIRED'));
    await http()
      .post(`${certificates(vehicleId)}/${certificateId}/correct`)
      .set(bearer(owner.token))
      .send({ expectedVersion: 1, reason: 'x', notes: 'x' })
      .expect(code(409, 'VEHICLE_RETIRED'));
    await http()
      .post(`${certificates(vehicleId)}/${certificateId}/void`)
      .set(bearer(owner.token))
      .send({ reason: 'x' })
      .expect(code(409, 'VEHICLE_RETIRED'));
    await http()
      .get(certificates(vehicleId))
      .set(bearer(owner.token))
      .expect(200);
    await http()
      .get(`/tenant/vehicles/${vehicleId}`)
      .set(bearer(owner.token))
      .expect(200)
      .expect(({ body }) =>
        expect(body).toMatchObject({
          canRecordTrainingCertificate: false,
          canVoidTrainingCertificate: false,
        }),
      );
  });
});
