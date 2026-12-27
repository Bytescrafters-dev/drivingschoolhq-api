import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AppModule } from '../../src/app.module.js';
import { CLOCK } from '../../src/common/clock/clock.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import {
  PlanLimitCode,
  PlatformRole,
} from '../../src/generated/prisma/enums.js';
import { OBJECT_STORAGE } from '../../src/storage/interfaces/object-storage.js';
import { createTestPrisma, resetDatabase } from './database.js';
import { FixedClock } from './fakes.js';
import { createPlatformAdmin } from './platform-fixtures.js';
import {
  applicationTypeId,
  publishSeededVersions,
} from './regulatory-fixtures.js';
import { InMemoryObjectStorage } from './storage-fakes.js';
import { createPlanPrice, createPricePlan } from './tenancy-fixtures.js';

const TEMP = 'Owner-Temp-Pass-1';
const REAL = 'Owner-Real-Pass-1';
const ADMIN_PASSWORD = 'Fixture-Password-1';

/** Monday 8 March 2027, 07:00 in Colombo. */
export const DAY_START = new Date('2027-03-08T07:00:00+05:30');

/** A time on that day (or `days` later), Colombo. */
export const at = (time: string, days = 0) =>
  new Date(
    new Date(`2027-03-08T${time}:00+05:30`).getTime() + days * 86_400_000,
  );

export interface Person {
  id: string;
  token: string;
  /** Instructor profile, when set up. */
  profileId: string;
}

export interface School {
  dsCode: string;
  tenantId: string;
  owner: string;
  branchId: string;
}

export interface Student {
  id: string;
  customerId: string;
  scanIdentifier: string;
  classId: (code: string) => string;
}

export type Harness = ReturnType<typeof practicalHarness>;

/** A running app with a controllable clock and practical-training helpers. */
export function practicalHarness() {
  let app: INestApplication;
  let prisma: PrismaClient;
  let planPriceId: string;
  let adminToken: string;
  let versions: Record<string, string>;
  let serial = 0;
  const clock = new FixedClock();
  const objects = new InMemoryObjectStorage();
  const http = () => request(app.getHttpServer());
  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
  const P = '/tenant/practical-training';

  beforeAll(async () => {
    prisma = createTestPrisma();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(OBJECT_STORAGE)
      .useValue(objects)
      .overrideProvider(CLOCK)
      .useValue(clock)
      .compile();
    app = moduleRef.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    clock.current = new Date(DAY_START);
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
    for (const code of Object.values(PlanLimitCode)) {
      await prisma.planLimit.create({
        data: { planId: plan.id, code, value: null },
      });
    }
    versions = await publishSeededVersions(prisma);
  });

  const post = (token: string, path: string, body: object = {}) =>
    http().post(path).set(bearer(token)).send(body);
  const put = (token: string, path: string, body: object = {}) =>
    http().put(path).set(bearer(token)).send(body);
  const patch = (token: string, path: string, body: object = {}) =>
    http().patch(path).set(bearer(token)).send(body);
  const get = (token: string, path: string) =>
    http().get(path).set(bearer(token));

  async function firstLogin(dsCode: string, email: string): Promise<string> {
    const login = async (password: string) =>
      (
        await http()
          .post('/tenant/auth/login')
          .send({ dsCode, email, password })
          .expect(200)
      ).body.accessToken as string;
    await post(await login(TEMP), '/tenant/auth/change-password', {
      currentPassword: TEMP,
      newPassword: REAL,
    }).expect(204);
    return login(REAL);
  }

  async function licenceBranch(token: string, id: string, no: string) {
    await post(token, `/tenant/branches/${id}/licence`, {
      licenceNumber: no,
      grade: 'A',
      issuedOn: '2026-01-15',
      expiresOn: '2028-01-14',
    }).expect(201);
  }

  async function school(dsCode = 'DS1'): Promise<School> {
    const created = await post(adminToken, '/platform/tenants', {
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
    }).expect(201);
    const owner = await firstLogin(dsCode, 'owner@school.lk');
    const branchId = (await get(owner, '/tenant/auth/me')).body.user
      .defaultBranchId as string;
    await licenceBranch(owner, branchId, 'DS/WP/0042');
    return { dsCode, tenantId: created.body.id, owner, branchId };
  }

  async function branch(s: School, name: string): Promise<string> {
    const id = (
      await post(s.owner, '/tenant/branches', {
        name,
        address: '5 Peradeniya Road',
        district: 'KANDY',
        phone: '0812223333',
      }).expect(201)
    ).body.id as string;
    await licenceBranch(s.owner, id, `DS/CP/${name}`);
    return id;
  }

  async function staff(
    s: School,
    role: string,
    options: { branchIds?: string[]; name?: string } = {},
  ): Promise<Person> {
    serial += 1;
    const email = `user${serial}@school.lk`;
    const branchIds = options.branchIds ?? [s.branchId];
    const id = (
      await post(s.owner, '/tenant/staff', {
        fullName: options.name ?? `The ${role}`,
        temporaryPassword: TEMP,
        email,
        role,
        branchAccess: 'SELECTED',
        branchIds,
        defaultBranchId: branchIds[0],
      }).expect(201)
    ).body.id as string;
    return { id, token: await firstLogin(s.dsCode, email), profileId: '' };
  }

  /** Staff with a completed instructor profile (grade A: every class). */
  async function instructor(
    s: School,
    options: { branchIds?: string[]; name?: string; role?: string } = {},
  ): Promise<Person> {
    const person = await staff(s, options.role ?? 'INSTRUCTOR', options);
    await post(person.token, `/tenant/instructors/${person.id}/profile`, {
      licenceNumber: `DI/WP/${serial}`,
      grade: 'A',
      issuedOn: '2026-01-15',
      expiresOn: '2028-01-14',
    }).expect(201);
    const profile = await prisma.instructorProfile.findFirstOrThrow({
      where: { tenantUserId: person.id },
    });
    return { ...person, profileId: profile.id };
  }

  async function vehicle(
    s: School,
    options: { vehicleClass?: string; branchId?: string } & Record<
      string,
      unknown
    > = {},
  ): Promise<string> {
    serial += 1;
    const { branchId, ...rest } = options;
    return (
      await http()
        .post('/tenant/vehicles')
        .set(bearer(s.owner))
        .set('X-Branch-Id', branchId ?? s.branchId)
        .send({
          registrationNumber: `CA${String.fromCharCode(65 + (serial % 26))}-${1000 + serial}`,
          vehicleClass: 'B',
          make: 'Toyota',
          model: 'Vitz',
          initialOdometerKm: 50_000,
          ...rest,
        })
        .expect(201)
    ).body.id as string;
  }

  /**
   * An application ready to drive: medical FIT and a learner permit for all
   * its classes (each can be left out).
   */
  async function student(
    s: School,
    options: {
      classes?: string[];
      branchId?: string;
      medical?: boolean;
      permit?: boolean;
      restrictions?: object[];
      customerId?: string;
      type?: string;
      existingLicence?: object;
    } = {},
  ): Promise<Student> {
    serial += 1;
    const branchId = options.branchId ?? s.branchId;
    const type = options.type ?? 'FIRST_LIGHT_LICENCE';
    const inBranch = (path: string, body: object) =>
      http()
        .post(path)
        .set(bearer(s.owner))
        .set('X-Branch-Id', branchId)
        .send(body);
    const customerId =
      options.customerId ??
      ((
        await inBranch('/tenant/customers', {
          lastName: `Perera ${serial}`,
          otherNames: 'Nimal Kumara',
          nameWithInitials: `N. K. Perera ${serial}`,
          nicNumber: `19911234${String(serial).padStart(4, '0')}`,
          dateOfBirth: '1991-08-21',
          gender: 'MALE',
          phone: '0771234567',
          addressLine1: '12 Temple Road',
          city: 'Kandy',
          district: 'KANDY',
          heightCm: 172,
        }).expect(201)
      ).body.customer.id as string);
    const application = (
      await inBranch('/tenant/licence-applications', {
        requestId: crypto.randomUUID(),
        customerId,
        applicationTypeId: await applicationTypeId(prisma, type),
        expectedVersionId: versions[type],
        existingLicence: options.existingLicence,
        vehicleClassCodes: options.classes ?? ['A', 'B'],
        packagePrice: { amount: '25000' },
      }).expect(201)
    ).body.application as {
      id: string;
      scanIdentifier: string;
      vehicleClasses: { id: string; vehicleClass: { code: string } }[];
    };
    const base = `/tenant/licence-applications/${application.id}`;
    if (options.medical !== false) {
      await post(s.owner, `${base}/medical-assessments/completed`, {
        requestId: crypto.randomUUID(),
        assessmentDate: '2027-03-01',
        classResults: application.vehicleClasses.map((c) => ({
          applicationVehicleClassId: c.id,
          outcome: options.restrictions ? 'FIT_WITH_RESTRICTIONS' : 'FIT',
        })),
        ...(options.restrictions ? { restrictions: options.restrictions } : {}),
      }).expect(201);
    }
    if (options.permit !== false) {
      await permit(
        s,
        application.id,
        application.vehicleClasses.map((c) => c.id),
      );
    }
    return {
      id: application.id,
      customerId,
      scanIdentifier: application.scanIdentifier,
      classId: (code) =>
        application.vehicleClasses.find((c) => c.vehicleClass.code === code)!
          .id,
    };
  }

  async function permit(
    s: School,
    applicationId: string,
    classIds: string[],
    dates = { issuedDate: '2027-03-01', expiryDate: '2028-08-31' },
  ) {
    await post(
      s.owner,
      `/tenant/licence-applications/${applicationId}/learner-permits`,
      {
        requestId: crypto.randomUUID(),
        issuanceType: 'INITIAL',
        ...dates,
        entitlements: classIds.map((id) => ({
          applicationVehicleClassId: id,
          entitlementIssuedDate: dates.issuedDate,
        })),
        prerequisiteReconciliation: { reason: 'Passed before joining us' },
      },
    ).expect(201);
  }

  function create(s: School, body: object, branchId = s.branchId) {
    return http()
      .post(`${P}/sessions`)
      .set(bearer(s.owner))
      .set('X-Branch-Id', branchId)
      .send(body);
  }

  /** A session with its vehicle, accepted by the instructor. */
  async function accepted(
    s: School,
    who: Person,
    vehicleId: string,
    options: {
      code?: string;
      from?: Date;
      to?: Date;
      branchId?: string;
      capacity?: number;
    } = {},
  ): Promise<string> {
    const id = (
      await create(
        s,
        {
          vehicleClassCode: options.code ?? 'B',
          scheduledStartAt: (options.from ?? at('09:00')).toISOString(),
          scheduledEndAt: (options.to ?? at('11:00')).toISOString(),
          capacity: options.capacity,
          vehicleId,
          instructorProfileId: who.profileId,
        },
        options.branchId,
      ).expect(201)
    ).body.id as string;
    await post(who.token, `${P}/sessions/${id}/accept`, {
      revision: 1,
    }).expect(200);
    return id;
  }

  /** Books and returns the booking id. */
  async function enrol(
    token: string,
    sessionId: string,
    applicationId: string,
    extra: object = {},
  ): Promise<string> {
    const { body } = await post(
      token,
      `${P}/sessions/${sessionId}/participants`,
      { requestId: crypto.randomUUID(), applicationId, ...extra },
    ).expect(201);
    return bookingOf(body, applicationId);
  }

  /** The live booking of an application in a session detail. */
  function bookingOf(detail: SessionBody, applicationId: string): string {
    return detail.participants.find(
      (p) =>
        p.applicationId === applicationId && p.attendanceStatus !== 'CANCELLED',
    )!.id;
  }

  /** Sends a command, acknowledging the warnings it returns. */
  async function acknowledging(
    send: (extra: object) => request.Test,
  ): Promise<{ response: request.Response; warnings: string[] }> {
    const refused = await send({}).expect(409);
    expect(refused.body.code).toBe('TRAINING_ACKNOWLEDGEMENT_REQUIRED');
    const details = refused.body.details ?? refused.body;
    const warnings = [
      ...new Set((details.warnings as { code: string }[]).map((w) => w.code)),
    ];
    return {
      response: await send({
        acknowledgement: { warnings, fingerprint: details.fingerprint },
      }),
      warnings,
    };
  }

  /** Cancels an application, waiving its outstanding balance. */
  async function cancelApplication(s: School, applicationId: string) {
    const base = `/tenant/licence-applications/${applicationId}`;
    const { financialSequence, outstanding } = (
      await get(s.owner, `${base}/financial-summary`).expect(200)
    ).body;
    // Strict settlement: the remaining balance is waived with the closure.
    return post(s.owner, `${base}/cancel`, {
      reason: 'Moved abroad',
      expectedFinancialSequence: financialSequence,
      ...(outstanding !== '0.00'
        ? {
            financialDisposition: 'WAIVE_OUTSTANDING',
            financialReason: 'Moved abroad: balance written off',
          }
        : {}),
    });
  }

  const code = (expected: string) => (res: request.Response) =>
    expect(res.body.code).toBe(expected);

  /** Uploads a small PDF and returns its file id (APPLICATION_DOCUMENT). */
  async function upload(token: string, name = 'copy.pdf'): Promise<string> {
    const bytes = new TextEncoder().encode('%PDF-1.4 copy');
    const uploaded = await http()
      .post('/tenant/files/uploads')
      .set(bearer(token))
      .send({
        purpose: 'APPLICATION_DOCUMENT',
        contentType: 'application/pdf',
        sizeBytes: bytes.length,
        fileName: name,
      })
      .expect(201);
    objects.put(
      uploaded.body.upload.fields.key as string,
      bytes,
      'application/pdf',
    );
    return uploaded.body.fileId as string;
  }

  return {
    P,
    clock,
    upload,
    http,
    bearer,
    post,
    put,
    patch,
    get,
    school,
    branch,
    staff,
    instructor,
    vehicle,
    student,
    permit,
    create,
    accepted,
    enrol,
    bookingOf,
    acknowledging,
    cancelApplication,
    code,
    get prisma() {
      return prisma;
    },
    get app() {
      return app;
    },
    overview: async (token: string, applicationId: string) =>
      (
        await get(
          token,
          `/tenant/licence-applications/${applicationId}/practical-training`,
        ).expect(200)
      ).body,
  };
}

interface SessionBody {
  participants: {
    id: string;
    applicationId: string;
    attendanceStatus: string;
  }[];
}
