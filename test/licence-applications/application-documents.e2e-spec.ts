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

describe('Licence application documents (e2e)', () => {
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

  const create = (token: string, s: School, body: object) =>
    http()
      .post('/tenant/licence-applications')
      .set(bearer(token))
      .set('X-Branch-Id', s.mainBranchId)
      .send(body);

  const base = (id: string) => `/tenant/licence-applications/${id}`;

  async function open(
    s: School,
    customerId: string,
    type = 'FIRST_LIGHT_LICENCE',
    vehicleClassCodes = ['B'],
    existingLicence?: object,
  ) {
    const body = {
      requestId: crypto.randomUUID(),
      customerId,
      applicationTypeId: await applicationTypeId(prisma, type),
      expectedVersionId: versions[type],
      vehicleClassCodes,
      packagePrice: { amount: '25000' },
      ...(existingLicence ? { existingLicence } : {}),
    };
    return (await create(s.owner, s, body).expect(201)).body.application;
  }

  type Checklist = {
    progress: Record<string, number>;
    items: {
      id: string;
      source: string;
      documentType: { code: string } | null;
      label: string;
      isRequired: boolean;
      collected: { notes: string | null; by: { fullName: string } } | null;
      file: { fileId: string; fileName: string; contentType: string } | null;
      history: { kind: string; notes: string | null; fileId: string | null }[];
    }[];
    removed: { id: string; removed: { reason: string } }[];
  };

  const checklist = async (token: string, id: string) =>
    (
      await http()
        .get(`${base(id)}/documents`)
        .set(bearer(token))
        .expect(200)
    ).body as Checklist;

  const item = (list: Checklist, code: string) =>
    list.items.find((i) => i.documentType?.code === code)!;

  /** Upload intent + the client's direct upload (simulated). */
  async function upload(
    token: string,
    bytes: Uint8Array = PDF_BYTES,
    contentType = 'application/pdf',
    purpose = 'APPLICATION_DOCUMENT',
  ): Promise<string> {
    const res = await http()
      .post('/tenant/files/uploads')
      .set(bearer(token))
      .send({
        purpose,
        contentType,
        sizeBytes: bytes.length,
        fileName: 'nic scan.pdf',
      })
      .expect(201);
    objects.put(res.body.upload.fields.key as string, bytes, contentType);
    return res.body.fileId as string;
  }

  const collect = (
    token: string,
    id: string,
    documentId: string,
    body: object,
  ) =>
    http()
      .patch(`${base(id)}/documents/${documentId}/collection`)
      .set(bearer(token))
      .send(body);

  const attach = (
    token: string,
    id: string,
    documentId: string,
    fileId: string,
  ) =>
    http()
      .put(`${base(id)}/documents/${documentId}/file`)
      .set(bearer(token))
      .send({ fileId });

  it('generates the checklist from the pinned configuration', async () => {
    const s = await onboard('DS401');
    const light = await open(s, await customer(s, '199112345701'));
    const list = await checklist(s.owner, light.id);
    expect(
      list.items.map((i) => [i.documentType?.code, i.isRequired, i.source]),
    ).toEqual([
      ['IDENTITY_DOCUMENT', true, 'CONFIGURED'],
      ['BIRTH_CERTIFICATE', true, 'CONFIGURED'],
      ['MEDICAL_CERTIFICATE', true, 'CONFIGURED'],
      ['PASSPORT_SIZE_PHOTOGRAPHS', false, 'CONFIGURED'],
    ]);
    expect(list.progress).toEqual({
      required: 3,
      requiredCollected: 0,
      optional: 1,
      optionalCollected: 0,
      withFile: 0,
    });

    const extend = await open(
      s,
      await customer(s, '199112345702'),
      'EXTEND_LIGHT_CLASS',
      ['A'],
      { classes: [{ vehicleClassCode: 'B' }] },
    );
    const extendList = await checklist(s.owner, extend.id);
    expect(item(extendList, 'BIRTH_CERTIFICATE').isRequired).toBe(false);
    expect(item(extendList, 'EXISTING_DRIVING_LICENCE').isRequired).toBe(true);
  });

  it('records collection and optional scans independently, with history', async () => {
    const s = await onboard('DS402');
    const desk = await staff('DS402', s, 'FRONT_DESK');
    const instructor = await staff('DS402', s, 'INSTRUCTOR');
    const accountant = await staff('DS402', s, 'ACCOUNTANT');
    const app = await open(s, await customer(s, '199112345711'));
    let list = await checklist(desk, app.id);
    const identity = item(list, 'IDENTITY_DOCUMENT').id;

    // Collected without any scan.
    await collect(desk, app.id, identity, {
      collected: true,
      notes: 'Original NIC sighted',
    }).expect(200);
    // Marking it again (even by someone else, without the note) changes
    // nothing: who, when and the note stay those of the actual collection.
    await collect(s.owner, app.id, identity, { collected: true }).expect(200);
    expect(
      item(await checklist(desk, app.id), 'IDENTITY_DOCUMENT').collected,
    ).toMatchObject({
      notes: 'Original NIC sighted',
      by: { fullName: 'The FRONT_DESK' },
    });
    // Unmarking needs a reason.
    await collect(desk, app.id, identity, { collected: false }).expect(400);
    await collect(desk, app.id, identity, {
      collected: false,
      reason: 'Marked on the wrong application',
    }).expect(200);
    list = (
      await collect(desk, app.id, identity, { collected: true }).expect(200)
    ).body;
    expect(item(list, 'IDENTITY_DOCUMENT')).toMatchObject({
      collected: { notes: null, by: { fullName: 'The FRONT_DESK' } },
      file: null,
      history: [
        { kind: 'COLLECTED', notes: 'Original NIC sighted' },
        { kind: 'UNCOLLECTED', notes: 'Marked on the wrong application' },
        { kind: 'COLLECTED', notes: null },
      ],
    });

    // A scan doesn't mark a document collected.
    const medical = item(list, 'MEDICAL_CERTIFICATE').id;
    const pdf = await upload(desk);
    list = (await attach(desk, app.id, medical, pdf).expect(200)).body;
    expect(item(list, 'MEDICAL_CERTIFICATE')).toMatchObject({
      collected: null,
      file: {
        fileId: pdf,
        fileName: 'nic scan.pdf',
        contentType: 'application/pdf',
      },
    });
    expect(list.progress).toMatchObject({ requiredCollected: 1, withFile: 1 });

    // Replacing keeps the old file; removing keeps collection.
    await collect(desk, app.id, medical, { collected: true }).expect(200);
    const jpeg = await upload(desk, JPEG_BYTES, 'image/jpeg');
    await attach(desk, app.id, medical, jpeg).expect(200);
    list = (
      await http()
        .delete(`${base(app.id)}/documents/${medical}/file`)
        .set(bearer(desk))
        .expect(200)
    ).body;
    expect(item(list, 'MEDICAL_CERTIFICATE')).toMatchObject({
      collected: expect.any(Object),
      file: null,
    });
    expect(
      item(list, 'MEDICAL_CERTIFICATE').history.map((h) => [h.kind, h.fileId]),
    ).toEqual([
      ['FILE_ATTACHED', pdf],
      ['COLLECTED', null],
      ['FILE_ATTACHED', jpeg],
      ['FILE_REMOVED', jpeg],
    ]);
    for (const fileId of [pdf, jpeg]) {
      expect(
        (await prisma.storedFile.findUniqueOrThrow({ where: { id: fileId } }))
          .status,
      ).toBe('AVAILABLE');
    }

    // Viewing a scan: managers only, short-lived, opened inline.
    const birth = item(list, 'BIRTH_CERTIFICATE').id;
    const scan = await upload(desk);
    await attach(desk, app.id, birth, scan).expect(200);
    const url = await http()
      .get(`${base(app.id)}/documents/${birth}/file`)
      .set(bearer(desk))
      .expect(200);
    expect(url.body.url).toContain('response-content-disposition=inline');
    await http()
      .get(`${base(app.id)}/documents/${birth}/file`)
      .set(bearer(instructor))
      .expect(403);
    await http()
      .get(`${base(app.id)}/documents/${birth}/file`)
      .set(bearer(accountant))
      .expect(403);
    await http()
      .get(`${base(app.id)}/documents/${medical}/file`)
      .set(bearer(desk))
      .expect(404)
      .expect(({ body }) => expect(body.code).toBe('DOCUMENT_FILE_NOT_SET'));
    // Instructors see the checklist (that a scan exists, not its name) but
    // can't change it.
    const seen = await checklist(instructor, app.id);
    expect(seen.progress.requiredCollected).toBe(2);
    expect(item(seen, 'BIRTH_CERTIFICATE').file).toEqual({
      attachedAt: expect.any(String),
    });
    expect(JSON.stringify(seen)).not.toContain('nic scan.pdf');
    await collect(instructor, app.id, birth, { collected: true }).expect(403);

    // Uploads are checked: content, purpose, single use.
    const fake = await upload(desk, JPEG_BYTES, 'application/pdf');
    await attach(desk, app.id, birth, fake)
      .expect(400)
      .expect(({ body }) => expect(body.code).toBe('FILE_TYPE_MISMATCH'));
    await attach(desk, app.id, medical, scan)
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe('FILE_ALREADY_USED'));
    const photo = await upload(
      desk,
      JPEG_BYTES,
      'image/jpeg',
      'CUSTOMER_PHOTO',
    );
    await attach(desk, app.id, birth, photo).expect(404);

    // Audit: ids only.
    const audits = await prisma.tenantAuditLog.findMany({
      where: { targetId: app.id, action: { contains: 'DOCUMENT' } },
    });
    expect(audits.map((a) => a.action)).toContain(
      'LICENCE_APPLICATION_DOCUMENT_FILE_VIEWED',
    );
    expect(JSON.stringify(audits)).not.toContain('PDF-');
  });

  it('adds and removes extra documents, and freezes the checklist once closed', async () => {
    const s = await onboard('DS403');
    const customerId = await customer(s, '199112345721');
    const app = await open(s, customerId);
    let list = (
      await http()
        .post(`${base(app.id)}/documents`)
        .set(bearer(s.owner))
        .send({ label: 'Police report', instructions: 'For the lost licence' })
        .expect(201)
    ).body as Checklist;
    const extra = list.items.find((i) => i.source === 'EXTRA')!;
    expect(extra).toMatchObject({
      label: 'Police report',
      isRequired: false,
      documentType: null,
      history: [{ kind: 'ADDED' }],
    });
    expect(list.progress).toMatchObject({ optional: 2 });
    await attach(s.owner, app.id, extra.id, await upload(s.owner)).expect(200);

    // Generated items can't be removed; extra ones are archived (reason).
    const identity = item(list, 'IDENTITY_DOCUMENT').id;
    await http()
      .post(`${base(app.id)}/documents/${identity}/archive`)
      .set(bearer(s.owner))
      .send({ reason: 'x' })
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe('DOCUMENT_NOT_REMOVABLE'));
    await http()
      .post(`${base(app.id)}/documents/${extra.id}/archive`)
      .set(bearer(s.owner))
      .send({})
      .expect(400);
    list = (
      await http()
        .post(`${base(app.id)}/documents/${extra.id}/archive`)
        .set(bearer(s.owner))
        .send({ reason: 'Not needed after all' })
        .expect(200)
    ).body;
    expect(list.items.some((i) => i.id === extra.id)).toBe(false);
    expect(list.removed).toEqual([
      expect.objectContaining({
        id: extra.id,
        removed: expect.objectContaining({ reason: 'Not needed after all' }),
      }),
    ]);
    expect(list.progress).toMatchObject({ optional: 1, withFile: 0 });
    await collect(s.owner, app.id, extra.id, { collected: true })
      .expect(409)
      .expect(({ body }) => expect(body.code).toBe('DOCUMENT_REMOVED'));

    // Activation doesn't wait for documents (photo + reviews only).
    const fileId = crypto.randomUUID();
    const owner = await prisma.tenantUser.findFirstOrThrow({
      where: { tenantId: s.tenantId, role: 'OWNER' },
    });
    await prisma.storedFile.create({
      data: {
        id: fileId,
        tenantId: s.tenantId,
        purpose: 'CUSTOMER_PHOTO',
        contentType: 'image/jpeg',
        sizeBytes: 1000,
        originalFileName: 'me.jpg',
        status: 'AVAILABLE',
        availableAt: new Date(),
        storageKey: `tenants/${s.tenantId}/files/${fileId}/x`,
        uploadedByTenantUserId: owner.id,
      },
    });
    await prisma.customer.update({
      where: { id: customerId },
      data: { profilePhotoFileId: fileId },
    });
    await http()
      .post(`${base(app.id)}/refresh-applicant-snapshot`)
      .set(bearer(s.owner))
      .expect(200);
    const review = (
      await http()
        .get(`${base(app.id)}/eligibility`)
        .set(bearer(s.owner))
        .expect(200)
    ).body;
    await http()
      .post(`${base(app.id)}/eligibility/acknowledgements`)
      .set(bearer(s.owner))
      .send({
        items: review.items
          .filter(
            (i: { requiresAcknowledgement: boolean }) =>
              i.requiresAcknowledgement,
          )
          .map(
            (i: {
              rule: { id: string };
              scope: { key: string };
              fingerprint: string;
            }) => ({
              ruleId: i.rule.id,
              scopeKey: i.scope.key,
              fingerprint: i.fingerprint,
            }),
          ),
      })
      .expect(200);
    await http()
      .post(`${base(app.id)}/activate`)
      .set(bearer(s.owner))
      .expect(200);
    // Still changeable while active.
    await collect(s.owner, app.id, identity, { collected: true }).expect(200);

    // Closed: read-only.
    await http()
      .post(`${base(app.id)}/cancel`)
      .set(bearer(s.owner))
      .send({
        reason: 'Moved away',
        expectedFinancialSequence: 1,
        financialDisposition: 'WAIVE_OUTSTANDING',
        financialReason: 'Nothing delivered',
      })
      .expect(200);
    await collect(s.owner, app.id, identity, { collected: false, reason: 'x' })
      .expect(409)
      .expect(({ body }) =>
        expect(body.code).toBe('INVALID_APPLICATION_TRANSITION'),
      );
    await http()
      .post(`${base(app.id)}/documents`)
      .set(bearer(s.owner))
      .send({ label: 'Late' })
      .expect(409);
    await checklist(s.owner, app.id);

    // Other schools can't reach it.
    const other = await onboard('DS404');
    await http()
      .get(`${base(app.id)}/documents`)
      .set(bearer(other.owner))
      .expect(404);
    await collect(other.owner, app.id, identity, { collected: true }).expect(
      404,
    );
    await http()
      .get(`${base(app.id)}/documents/${identity}/file`)
      .set(bearer(other.owner))
      .expect(404);
  });

  it('keeps documents inside their application, school and branch', async () => {
    const s = await onboard('DS405');
    const app = await open(s, await customer(s, '199112345731'));
    const otherApp = await open(s, await customer(s, '199112345732'));
    const mine = item(await checklist(s.owner, app.id), 'IDENTITY_DOCUMENT').id;

    // An item of another application is not found there.
    await collect(s.owner, otherApp.id, mine, { collected: true })
      .expect(404)
      .expect(({ body }) =>
        expect(body.code).toBe('APPLICATION_DOCUMENT_NOT_FOUND'),
      );
    await attach(s.owner, otherApp.id, mine, await upload(s.owner)).expect(404);

    // Another school's upload can't be attached.
    const other = await onboard('DS406');
    await attach(s.owner, app.id, mine, await upload(other.owner)).expect(404);

    // Staff of another branch get 404 on every route.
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
    const kandyDesk = await firstLogin('DS405', 'kandy.desk@school.lk');
    const scan = await upload(kandyDesk);
    const calls = [
      () => http().get(`${base(app.id)}/documents`),
      () => http().get(`${base(app.id)}/documents/${mine}/file`),
      () =>
        http()
          .patch(`${base(app.id)}/documents/${mine}/collection`)
          .send({ collected: true }),
      () =>
        http()
          .put(`${base(app.id)}/documents/${mine}/file`)
          .send({ fileId: scan }),
      () => http().delete(`${base(app.id)}/documents/${mine}/file`),
      () =>
        http()
          .post(`${base(app.id)}/documents`)
          .send({ label: 'x' }),
      () =>
        http()
          .post(`${base(app.id)}/documents/${mine}/archive`)
          .send({ reason: 'x' }),
    ];
    for (const call of calls) {
      await call().set(bearer(kandyDesk)).set('X-Branch-Id', kandy).expect(404);
    }
  });
});
