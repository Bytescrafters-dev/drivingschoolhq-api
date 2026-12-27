import type request from 'supertest';
import {
  practicalHarness,
  type School,
  type Student,
} from '../support/practical-harness.js';

/**
 * Chunk 16: licence issuance (the DMT-endorsed learner permit as evidence)
 * and the application's finalization ("Mark licence issued & complete").
 *
 * The clock starts Monday 8 March 2027 (Colombo). Permits are dated
 * November 2026, so the learner period has passed and practical tests can be
 * taken (and passed) today.
 */
describe('Licence issuance and finalization (e2e)', () => {
  const h = practicalHarness();
  const T = '/tenant/practical-tests';
  const I = '/tenant/licence-issuances';
  const app = (id: string) => `/tenant/licence-applications/${id}`;
  const TODAY = '2027-03-08';

  async function ready(
    s: School,
    options: Parameters<typeof h.student>[1] = {},
  ): Promise<Student> {
    const st = await h.student(s, { ...options, permit: false });
    await h.permit(
      s,
      st.id,
      (options.classes ?? ['A', 'B']).map((c) => st.classId(c)),
      { issuedDate: '2026-11-02', expiryDate: '2028-05-01' },
    );
    await h.prisma.licenceApplication.update({
      where: { id: st.id },
      data: { status: 'ACTIVE', activatedAt: new Date() },
    });
    return st;
  }

  async function acknowledging(send: (extra: object) => request.Test) {
    const first = await send({});
    if (first.body?.code !== 'PRACTICAL_TEST_ACKNOWLEDGEMENT_REQUIRED')
      return first;
    const details = first.body.details;
    return send({
      acknowledgement: {
        warnings: [
          ...new Set(
            (details.warnings as { code: string }[]).map((w) => w.code),
          ),
        ],
        fingerprint: details.fingerprint,
      },
    });
  }

  /** Schedules the classes' practical tests today; returns attempt ids. */
  async function schedule(s: School, st: Student, codes: string[]) {
    const res = await acknowledging((extra) =>
      h.post(s.owner, `${app(st.id)}/practical-tests/schedule`, {
        requestId: crypto.randomUUID(),
        classes: codes.map((code) => ({
          applicationVehicleClassId: st.classId(code),
          scheduledDate: TODAY,
        })),
        ...extra,
      }),
    );
    expect(res.status).toBe(201);
    const items = (
      await h.get(s.owner, `${app(st.id)}/practical-tests`).expect(200)
    ).body.history.items as {
      id: string;
      vehicleClassCode: string;
      status: string;
      version: number;
    }[];
    return Object.fromEntries(
      codes.map((code) => [
        code,
        items.find(
          (a) => a.vehicleClassCode === code && a.status === 'SCHEDULED',
        )!,
      ]),
    );
  }

  /** Schedules and passes the classes' practical tests today. */
  async function pass(s: School, st: Student, codes: string[]) {
    const attempts = await schedule(s, st, codes);
    for (const code of codes) {
      await h
        .post(s.owner, `${T}/${attempts[code].id}/result`, {
          result: 'PASSED',
          expectedVersion: attempts[code].version,
          actualTestDate: TODAY,
          confirmExaminationConducted: true,
          vehicle: { source: 'EXTERNAL', registrationNumber: 'CAB 1234' },
        })
        .expect(200);
    }
    return attempts;
  }

  const evidence = (st: Student, codes: string[], extra: object = {}) => ({
    confirmedEndorsedLearnerPermit: true,
    issuedDate: TODAY,
    classes: codes.map((c) => ({ applicationVehicleClassId: st.classId(c) })),
    ...extra,
  });
  const record = (token: string, st: Student, body: object) =>
    h.post(token, `${app(st.id)}/licence-issuance`, body);
  const readiness = async (token: string, id: string) =>
    (await h.get(token, `${app(id)}/finalization-readiness`).expect(200)).body;
  const finance = async (token: string, id: string) =>
    (await h.get(token, `${app(id)}/financial-summary`).expect(200)).body;
  const pay = (token: string, id: string, amount: string) =>
    h
      .post(token, `${app(id)}/payments`, {
        requestId: crypto.randomUUID(),
        amount,
        method: 'CASH',
      })
      .expect(201);

  it('records the endorsement for the current classes (B1 withdrawn), while money is still owed', async () => {
    const s = await h.school();
    const desk = await h.staff(s, 'FRONT_DESK');
    const st = await ready(s, { classes: ['A', 'B', 'B1'] });

    // Nothing to record before the tests are passed.
    let r = await readiness(desk.token, st.id);
    expect(r.label).toBe('NOT_READY');
    expect(
      r.practicalTests.blockers.map((b: { code: string }) => b.code),
    ).toEqual([
      'PRACTICAL_TEST_NOT_PASSED',
      'PRACTICAL_TEST_NOT_PASSED',
      'PRACTICAL_TEST_NOT_PASSED',
    ]);
    await record(desk.token, st, evidence(st, ['A', 'B', 'B1']))
      .expect(409)
      .expect(h.code('INCOMPLETE_REQUIRED_PRACTICAL_TESTS'));

    // A and B pass; B1 is withdrawn.
    await pass(s, st, ['A', 'B']);
    const { financialSequence } = await finance(s.owner, st.id);
    await h
      .post(s.owner, `${app(st.id)}/class-amendments`, {
        expectedFinancialSequence: financialSequence,
        reason: 'Customer request',
        withdraw: ['B1'],
        price: { unchanged: true },
      })
      .expect(201);

    r = await readiness(desk.token, st.id);
    expect(r.label).toBe('READY_TO_RECORD');
    expect(r.capabilities.canRecordIssuance).toBe(true);
    // Front desk sees the amounts (finance viewers only).
    expect(r.financialSettlement).toMatchObject({
      outstanding: '25000.00',
      settled: false,
    });

    // Validation: confirmation, exact coverage, dates.
    await record(
      desk.token,
      st,
      evidence(st, ['A', 'B'], { confirmedEndorsedLearnerPermit: false }),
    )
      .expect(400)
      .expect(h.code('OFFICIAL_ENDORSEMENT_NOT_CONFIRMED'));
    await record(desk.token, st, evidence(st, ['A']))
      .expect(409)
      .expect(({ body }) => {
        expect(body.code).toBe('ISSUANCE_CLASS_COVERAGE_MISMATCH');
        expect(body.details.missingClassCodes).toEqual(['B']);
      });
    await record(desk.token, st, evidence(st, ['A', 'B', 'B1']))
      .expect(409)
      .expect(({ body }) =>
        expect(body.details.unexpectedClassCodes).toEqual(['B1']),
      );
    await record(
      desk.token,
      st,
      evidence(st, ['A', 'B'], { issuedDate: '2027-03-09' }),
    )
      .expect(400)
      .expect(h.code('LICENCE_ISSUANCE_DATE_IN_FUTURE'));
    await record(
      desk.token,
      st,
      evidence(st, ['A', 'B'], { issuedDate: '2027-03-07' }),
    )
      .expect(400)
      .expect(h.code('LICENCE_ISSUANCE_BEFORE_PRACTICAL_TEST'));
    await record(
      desk.token,
      st,
      evidence(st, ['A', 'B'], { expiryDate: TODAY }),
    )
      .expect(400)
      .expect(h.code('LICENCE_ISSUANCE_EXPIRY_INVALID'));

    // Recorded although nothing has been paid yet.
    const requestId = crypto.randomUUID();
    const recorded = (
      await record(
        desk.token,
        st,
        evidence(st, ['A', 'B'], { requestId, officialReference: 'WP/123' }),
      ).expect(201)
    ).body;
    expect(recorded.current).toMatchObject({
      status: 'RECORDED',
      issuanceType: 'TEMPORARY_ENDORSED_LEARNER_PERMIT',
      issuedDate: TODAY,
      expiryDate: null,
      officialReference: 'WP/123',
      hasCopy: false,
      version: 1,
    });
    expect(
      recorded.current.classes
        .map((c: { vehicleClassCode: string }) => c.vehicleClassCode)
        .sort(),
    ).toEqual(['A', 'B']);
    // The source permit entitlement and practical pass are linked.
    for (const c of recorded.current.classes) {
      expect(c.learnerPermitEntitlementId).toBeTruthy();
      expect(c.practicalTestAttemptId).toBeTruthy();
      expect(c.practicalTestPassDate).toBe(TODAY);
    }
    const issuanceId = recorded.current.id as string;

    // Retries: same request id or identical evidence → the same record.
    await record(
      desk.token,
      st,
      evidence(st, ['A', 'B'], { requestId, officialReference: 'WP/123' }),
    ).expect(201);
    await record(
      desk.token,
      st,
      evidence(st, ['A', 'B'], { officialReference: 'WP/123' }),
    ).expect(201);
    expect(
      await h.prisma.licenceIssuance.count({ where: { applicationId: st.id } }),
    ).toBe(1);
    // Different evidence → a review, never a silent overwrite.
    await record(
      desk.token,
      st,
      evidence(st, ['A', 'B'], { expiryDate: '2027-09-08' }),
    )
      .expect(409)
      .expect(h.code('ISSUANCE_ALREADY_CONFIRMED_REVIEW_REQUIRED'));

    // The stage follows the evidence; the application stays ACTIVE.
    const stages = (await h.get(desk.token, `${app(st.id)}/stages`).expect(200))
      .body;
    const stage = (stages.stages ?? stages.items ?? stages).find(
      (x: { stageType: string }) => x.stageType === 'LICENCE_ISSUANCE',
    );
    expect(stage.progressStatus).toBe('COMPLETED');
    expect(stage.licenceIssuance).toMatchObject({
      endorsementConfirmed: true,
      issuanceId,
      classCodes: expect.arrayContaining(['A', 'B']),
    });
    r = await readiness(desk.token, st.id);
    expect(r).toMatchObject({
      applicationStatus: 'ACTIVE',
      label: 'ENDORSED_AWAITING_SETTLEMENT',
      blockers: ['APPLICATION_OUTSTANDING_BALANCE'],
    });
    expect(r.capabilities).toMatchObject({
      canComplete: false,
      canCompleteWithWaiver: true,
      canRecordPayment: true,
      canAbandon: false,
    });

    // Instructors see no amounts and can't record or complete.
    const instructor = await h.staff(s, 'INSTRUCTOR');
    const seen = await readiness(instructor.token, st.id);
    expect(seen.financialSettlement).toEqual({ settled: false });
    await record(instructor.token, st, evidence(st, ['A', 'B'])).expect(403);
    await h.post(instructor.token, `${app(st.id)}/complete`, {}).expect(403);

    // The recorded evidence is never contradicted silently.
    await h
      .post(s.owner, `${app(st.id)}/abandon`, { reason: 'Gone' })
      .expect(409)
      .expect(h.code('LICENCE_ISSUANCE_RECORDED'));
    await h
      .post(s.owner, `${app(st.id)}/cancel`, { reason: 'Gone' })
      .expect(409)
      .expect(h.code('LICENCE_ISSUANCE_RECORDED'));
    const seq = (await finance(s.owner, st.id)).financialSequence;
    await h
      .post(s.owner, `${app(st.id)}/class-amendments`, {
        expectedFinancialSequence: seq,
        reason: 'Customer request',
        withdraw: ['A'],
        price: { unchanged: true },
      })
      .expect(409)
      .expect(h.code('LICENCE_ISSUANCE_RECORDED'));
    const aPass = recorded.current.classes.find(
      (c: { vehicleClassCode: string }) => c.vehicleClassCode === 'A',
    ).practicalTestAttemptId;
    await h
      .post(s.owner, `${T}/${aPass}/review`, {
        reason: 'OTHER',
        notes: 'DMT queried',
      })
      .expect(409)
      .expect(h.code('LICENCE_ISSUANCE_RECORDED'));
  });

  it('completes only once settled: 25,000 / 20,000 paid / +2,000 fee / 3,000 paid / rest waived inline', async () => {
    const s = await h.school();
    const desk = await h.staff(s, 'FRONT_DESK');
    const st = await ready(s, { classes: ['B'] });
    await pass(s, st, ['B']);

    // Completing needs the endorsement first.
    await h
      .post(desk.token, `${app(st.id)}/complete`, {})
      .expect(409)
      .expect(h.code('OFFICIAL_ENDORSEMENT_NOT_CONFIRMED'));
    const issuanceId = (
      await record(desk.token, st, evidence(st, ['B'])).expect(201)
    ).body.current.id as string;

    await pay(desk.token, st.id, '20000');
    const fee = (await finance(s.owner, st.id)).financialSequence;
    await h
      .post(s.owner, `${app(st.id)}/package-price-revisions`, {
        expectedFinancialSequence: fee,
        amount: '27000',
        reasonCode: 'CORRECTION',
        notes: 'Extra lesson',
      })
      .expect(201);
    await pay(desk.token, st.id, '3000');
    const summary = await finance(desk.token, st.id);
    expect(summary.outstanding).toBe('4000.00');

    await h
      .post(desk.token, `${app(st.id)}/complete`, {})
      .expect(409)
      .expect(({ body }) =>
        expect(body).toMatchObject({
          code: 'APPLICATION_OUTSTANDING_BALANCE',
          details: { outstanding: '4000.00', allowed: ['WAIVE_OUTSTANDING'] },
        }),
      );
    // Never the old "keep as receivable".
    await h
      .post(desk.token, `${app(st.id)}/complete`, {
        expectedFinancialSequence: summary.financialSequence,
        financialDisposition: 'KEEP_RECEIVABLE',
        financialReason: 'Later',
      })
      .expect(400);
    // A stale issuance reference is refused.
    await h
      .post(desk.token, `${app(st.id)}/complete`, {
        licenceIssuanceId: crypto.randomUUID(),
        expectedFinancialSequence: summary.financialSequence,
        financialDisposition: 'WAIVE_OUTSTANDING',
        financialReason: 'Goodwill',
      })
      .expect(409)
      .expect(h.code('LICENCE_ISSUANCE_CHANGED'));

    const done = (
      await h
        .post(desk.token, `${app(st.id)}/complete`, {
          licenceIssuanceId: issuanceId,
          notes: 'Licence handed over',
          expectedFinancialSequence: summary.financialSequence,
          financialDisposition: 'WAIVE_OUTSTANDING',
          financialReason: 'Goodwill discount',
        })
        .expect(200)
    ).body;
    expect(done.application.status).toBe('COMPLETED');
    expect(done.financialSummary).toMatchObject({
      outstanding: '0.00',
      waived: '4000.00',
      netCollected: '23000.00',
      settlement: 'SETTLED',
    });
    const closure = await h.prisma.applicationFinancialClosure.findFirstOrThrow(
      { where: { applicationId: st.id } },
    );
    expect(closure).toMatchObject({
      terminalStatus: 'COMPLETED',
      disposition: 'WAIVE_OUTSTANDING',
      licenceIssuanceId: issuanceId,
    });
    // A retry returns the closed case; nothing is written twice.
    expect(
      (await h.post(desk.token, `${app(st.id)}/complete`, {}).expect(200)).body
        .application.status,
    ).toBe('COMPLETED');
    expect(
      await h.prisma.applicationFinancialClosure.count({
        where: { applicationId: st.id },
      }),
    ).toBe(1);
    expect((await readiness(desk.token, st.id)).label).toBe('COMPLETED');

    // After closure: void refused; a manager's correction is flagged.
    const desk2 = await h.staff(s, 'FRONT_DESK');
    await h
      .post(desk2.token, `${I}/${issuanceId}/correct`, {
        expectedVersion: 1,
        reason: 'x',
      })
      .expect(403);
    await h
      .post(s.owner, `${I}/${issuanceId}/void`, {
        expectedVersion: 1,
        reason: 'Mistake',
      })
      .expect(409)
      .expect(h.code('APPLICATION_ALREADY_FINALIZED'));
    const corrected = (
      await h
        .post(s.owner, `${I}/${issuanceId}/correct`, {
          expectedVersion: 1,
          reason: 'Reference was missing',
          officialReference: 'WP/999',
        })
        .expect(200)
    ).body;
    expect(corrected.current).toMatchObject({
      officialReference: 'WP/999',
      version: 2,
    });
    const audit = await h.prisma.tenantAuditLog.findFirstOrThrow({
      where: { action: 'LICENCE_ISSUANCE_CORRECTED' },
    });
    expect(audit.metadata).toMatchObject({
      applicationFinalized: true,
      reviewRequired: true,
    });
    // The closure snapshot is untouched.
    expect(
      (
        await h.prisma.licenceApplication.findUniqueOrThrow({
          where: { id: st.id },
        })
      ).status,
    ).toBe('COMPLETED');
  });

  it('records and completes in one step for a fully paid case', async () => {
    const s = await h.school();
    const st = await ready(s, { classes: ['A', 'B'] });
    await pass(s, st, ['A', 'B']);
    await pay(s.owner, st.id, '25000');
    expect((await readiness(s.owner, st.id)).label).toBe('READY_TO_RECORD');

    // Front desk lacks nothing here; an instructor-like role can't carry evidence.
    const done = (
      await h
        .post(s.owner, `${app(st.id)}/complete`, {
          evidence: evidence(st, ['A', 'B']),
        })
        .expect(200)
    ).body;
    expect(done.application.status).toBe('COMPLETED');
    const issuance = await h.prisma.licenceIssuance.findFirstOrThrow({
      where: { applicationId: st.id },
    });
    expect(issuance.status).toBe('RECORDED');
    const closure = await h.prisma.applicationFinancialClosure.findFirstOrThrow(
      { where: { applicationId: st.id } },
    );
    expect(closure).toMatchObject({
      disposition: 'NONE',
      licenceIssuanceId: issuance.id,
    });
  });

  it('blocks completion while credit is owed back, until it is refunded', async () => {
    const s = await h.school();
    const st = await ready(s, { classes: ['B'] });
    await pass(s, st, ['B']);
    await pay(s.owner, st.id, '25000');
    const seq = (await finance(s.owner, st.id)).financialSequence;
    await h
      .post(s.owner, `${app(st.id)}/package-price-revisions`, {
        expectedFinancialSequence: seq,
        amount: '20000',
        reasonCode: 'CORRECTION',
        notes: 'Wrong package',
      })
      .expect(201);
    await record(s.owner, st, evidence(st, ['B'])).expect(201);
    const r = await readiness(s.owner, st.id);
    expect(r).toMatchObject({
      label: 'ENDORSED_AWAITING_SETTLEMENT',
      blockers: ['APPLICATION_REFUNDABLE_CREDIT_UNRESOLVED'],
      capabilities: { canResolveCredit: true, canCompleteWithWaiver: false },
    });
    await h
      .post(s.owner, `${app(st.id)}/complete`, {
        expectedFinancialSequence: seq + 1,
        financialDisposition: 'WAIVE_OUTSTANDING',
        financialReason: 'x',
      })
      .expect(409)
      .expect(h.code('APPLICATION_REFUNDABLE_CREDIT_UNRESOLVED'));
    await h
      .post(s.owner, `${app(st.id)}/refunds`, {
        requestId: crypto.randomUUID(),
        amount: '5000',
        method: 'CASH',
        reason: 'Refund before completing',
      })
      .expect(201);
    expect((await readiness(s.owner, st.id)).label).toBe('READY_TO_COMPLETE');
    await h.post(s.owner, `${app(st.id)}/complete`, {}).expect(200);
  });

  it('abandons with a waiver (25,000 / 10,000 paid / 15,000 waived) and cancels open appointments', async () => {
    const s = await h.school();
    const st = await ready(s, { classes: ['A', 'B'] });
    const attempts = await schedule(s, st, ['A', 'B']);
    await pay(s.owner, st.id, '10000');
    await h
      .post(s.owner, `${app(st.id)}/abandon`, { reason: 'No contact' })
      .expect(409)
      .expect(h.code('APPLICATION_OUTSTANDING_BALANCE'));
    const seq = (await finance(s.owner, st.id)).financialSequence;
    const closed = (
      await h
        .post(s.owner, `${app(st.id)}/abandon`, {
          reason: 'No contact for six months',
          expectedFinancialSequence: seq,
          financialDisposition: 'WAIVE_OUTSTANDING',
          financialReason: 'Uncollectable',
        })
        .expect(200)
    ).body;
    expect(closed.application.status).toBe('ABANDONED');
    expect(closed.financialSummary).toMatchObject({
      netCollected: '10000.00',
      waived: '15000.00',
      outstanding: '0.00',
    });
    for (const a of Object.values(attempts)) {
      expect(
        (
          await h.prisma.practicalTestAttempt.findUniqueOrThrow({
            where: { id: a.id },
          })
        ).status,
      ).toBe('CANCELLED');
    }
    expect((await readiness(s.owner, st.id)).label).toBe('ABANDONED');
    await record(s.owner, st, evidence(st, ['A', 'B']))
      .expect(409)
      .expect(h.code('APPLICATION_NOT_ACTIVE'));
  });

  it('voids an entry made in error, records it again, and keeps the copy behind signed URLs', async () => {
    const s = await h.school();
    const desk = await h.staff(s, 'FRONT_DESK');
    const st = await ready(s, { classes: ['B'] });
    await pass(s, st, ['B']);

    // A copy attached when recording.
    const fileId = await h.upload(desk.token, 'endorsed.pdf');
    const first = (
      await record(desk.token, st, evidence(st, ['B'], { fileId })).expect(201)
    ).body.current;
    expect(first.hasCopy).toBe(true);
    const url = (await h.get(desk.token, `${I}/${first.id}/file`).expect(200))
      .body;
    expect(url.url).toBeTruthy();

    // Front desk can't void; a stale version is refused.
    await h
      .post(desk.token, `${I}/${first.id}/void`, {
        expectedVersion: 1,
        reason: 'Wrong person',
      })
      .expect(403);
    await h
      .post(s.owner, `${I}/${first.id}/void`, {
        expectedVersion: 2,
        reason: 'Wrong person',
      })
      .expect(409)
      .expect(h.code('LICENCE_ISSUANCE_STALE_REVISION'));
    const voided = (
      await h
        .post(s.owner, `${I}/${first.id}/void`, {
          expectedVersion: 1,
          reason: 'Recorded on the wrong application',
        })
        .expect(200)
    ).body;
    expect(voided.current).toBeNull();
    expect(voided.history[0]).toMatchObject({
      status: 'VOIDED',
      voided: { reason: 'Recorded on the wrong application' },
    });
    const stages = (await h.get(desk.token, `${app(st.id)}/stages`).expect(200))
      .body;
    const stage = (stages.stages ?? stages.items ?? stages).find(
      (x: { stageType: string }) => x.stageType === 'LICENCE_ISSUANCE',
    );
    expect(stage.progressStatus).toBe('PENDING');
    expect((await readiness(desk.token, st.id)).label).toBe('READY_TO_RECORD');
    // Corrections on a voided record are refused.
    await h
      .post(s.owner, `${I}/${first.id}/correct`, {
        expectedVersion: 2,
        reason: 'x',
        notes: 'y',
      })
      .expect(409)
      .expect(h.code('LICENCE_ISSUANCE_VOIDED'));

    // Recorded again, then a copy attached later.
    const second = (
      await record(desk.token, st, evidence(st, ['B'])).expect(201)
    ).body.current;
    expect(second.id).not.toBe(first.id);
    expect(second.hasCopy).toBe(false);
    await h
      .get(desk.token, `${I}/${second.id}/file`)
      .expect(404)
      .expect(h.code('LICENCE_ISSUANCE_FILE_NOT_FOUND'));
    const later = await h.upload(desk.token, 'scan.pdf');
    const attached = (
      await h
        .put(desk.token, `${I}/${second.id}/document`, { fileId: later })
        .expect(200)
    ).body.current;
    expect(attached).toMatchObject({ hasCopy: true, version: 2 });
    expect(attached.history.map((e: { kind: string }) => e.kind)).toEqual(
      expect.arrayContaining(['RECORDED', 'DOCUMENT_ATTACHED']),
    );
  });

  it('refuses completion while an official appointment is open (written test scheduled, then awaiting its result)', async () => {
    const s = await h.school();
    const st = await ready(s, { classes: ['B'] });
    await pass(s, st, ['B']);
    await pay(s.owner, st.id, '25000');
    await record(s.owner, st, evidence(st, ['B'])).expect(201);

    // A written test appointment booked after all.
    const date = '2027-03-10';
    const r = (
      await h
        .get(s.owner, `${app(st.id)}/written-tests/readiness?date=${date}`)
        .expect(200)
    ).body;
    await h
      .post(s.owner, `${app(st.id)}/written-tests`, {
        requestId: crypto.randomUUID(),
        scheduledDate: date,
        acknowledgedWarningCodes: r.acknowledgementsRequired,
        expectedReadinessFingerprint: r.fingerprint,
      })
      .expect(201);
    const written = await h.prisma.writtenTestAttempt.findFirstOrThrow({
      where: { applicationId: st.id },
    });

    const ready1 = await readiness(s.owner, st.id);
    expect(ready1).toMatchObject({
      label: 'ENDORSED_AWAITING_SETTLEMENT',
      blockers: ['APPLICATION_OPERATIONAL_ACTIVITY_UNRESOLVED'],
      openAppointments: [
        {
          kind: 'WRITTEN_TEST',
          attemptId: written.id,
          status: 'SCHEDULED',
          scheduledDate: date,
        },
      ],
    });
    await h
      .post(s.owner, `${app(st.id)}/complete`, {})
      .expect(409)
      .expect(({ body }) => {
        expect(body.code).toBe('APPLICATION_OPERATIONAL_ACTIVITY_UNRESOLVED');
        expect(body.details.appointments[0]).toMatchObject({
          kind: 'WRITTEN_TEST',
          status: 'SCHEDULED',
        });
      });

    // Awaiting its result still blocks completion.
    h.clock.current = new Date('2027-03-10T08:00:00+05:30');
    await h
      .post(s.owner, `/tenant/written-tests/${written.id}/record-attendance`, {
        status: 'ATTENDED',
        actualExamDate: date,
      })
      .expect(200);
    await h
      .post(s.owner, `${app(st.id)}/complete`, {})
      .expect(409)
      .expect(h.code('APPLICATION_OPERATIONAL_ACTIVITY_UNRESOLVED'));
  });

  it('replays retries that carry a copy and refuses replaying a voided recording', async () => {
    const s = await h.school();
    const st = await ready(s, { classes: ['B'] });
    await pass(s, st, ['B']);
    const requestId = crypto.randomUUID();
    const body = evidence(st, ['B'], {
      requestId,
      fileId: await h.upload(s.owner),
    });
    const first = (await record(s.owner, st, body).expect(201)).body.current;
    // The response was lost: the same request again returns the record.
    const again = (await record(s.owner, st, body).expect(201)).body.current;
    expect(again.id).toBe(first.id);
    expect(again.hasCopy).toBe(true);

    // Voided: replaying its request id is refused (record anew instead).
    await h
      .post(s.owner, `${I}/${first.id}/void`, {
        expectedVersion: 1,
        reason: 'Wrong date',
      })
      .expect(200);
    await record(s.owner, st, body)
      .expect(409)
      .expect(h.code('LICENCE_ISSUANCE_VOIDED'));
    await h
      .post(s.owner, `${app(st.id)}/complete`, {
        evidence: evidence(st, ['B'], { requestId }),
      })
      .expect(409)
      .expect(h.code('LICENCE_ISSUANCE_VOIDED'));

    // Record & complete with a copy, then retry the identical request.
    await pay(s.owner, st.id, '25000');
    const complete = {
      evidence: evidence(st, ['B'], {
        requestId: crypto.randomUUID(),
        fileId: await h.upload(s.owner),
      }),
    };
    await h.post(s.owner, `${app(st.id)}/complete`, complete).expect(200);
    expect(
      (await h.post(s.owner, `${app(st.id)}/complete`, complete).expect(200))
        .body.application.status,
    ).toBe('COMPLETED');
    expect(
      await h.prisma.licenceIssuance.count({
        where: { applicationId: st.id, status: 'RECORDED' },
      }),
    ).toBe(1);
  });

  it('keeps issuance records inside the school and branch', async () => {
    const s = await h.school();
    const kandy = await h.branch(s, 'Kandy');
    const kandyDesk = await h.staff(s, 'FRONT_DESK', { branchIds: [kandy] });
    const st = await ready(s, { classes: ['B'] });
    await pass(s, st, ['B']);
    const issuanceId = (
      await record(
        s.owner,
        st,
        evidence(st, ['B'], { fileId: await h.upload(s.owner) }),
      ).expect(201)
    ).body.current.id as string;

    const other = await h.school('DS2');
    for (const token of [other.owner, kandyDesk.token]) {
      await h.get(token, `${app(st.id)}/licence-issuance`).expect(404);
      await h.get(token, `${app(st.id)}/finalization-readiness`).expect(404);
      await record(token, st, evidence(st, ['B'])).expect(404);
      await h.post(token, `${app(st.id)}/complete`, {}).expect(404);
      await h
        .get(token, `${I}/${issuanceId}/file`)
        .expect(404)
        .expect(h.code('LICENCE_ISSUANCE_NOT_FOUND'));
      await h
        .put(token, `${I}/${issuanceId}/document`, {
          fileId: await h.upload(token),
        })
        .expect(404);
    }
    await h
      .post(other.owner, `${I}/${issuanceId}/correct`, {
        expectedVersion: 1,
        reason: 'x',
        notes: 'y',
      })
      .expect(404);
    await h
      .post(other.owner, `${I}/${issuanceId}/void`, {
        expectedVersion: 1,
        reason: 'x',
      })
      .expect(404);
    // Another application's class can't be listed.
    const st2 = await ready(s, { classes: ['B'] });
    await record(s.owner, st2, {
      ...evidence(st2, []),
      classes: [{ applicationVehicleClassId: st.classId('B') }],
    })
      .expect(400)
      .expect(h.code('LICENCE_ISSUANCE_CLASS_NOT_IN_APPLICATION'));
  });
});
