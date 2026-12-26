import type request from 'supertest';
import {
  at,
  practicalHarness,
  type School,
  type Student,
} from '../support/practical-harness.js';

/**
 * Chunk 15: official practical tests. Dated attempts per class, the trial
 * day desk (lookup, check-in, result), reattempts, reviews, corrections and
 * the class completion they drive.
 *
 * The clock starts Monday 8 March 2027 (Colombo). Permits are dated
 * November 2026, so the three-month learner period has already passed.
 */
describe('Practical tests (e2e)', () => {
  const h = practicalHarness();
  const T = '/tenant/practical-tests';
  const base = (id: string) =>
    `/tenant/licence-applications/${id}/practical-tests`;

  /** An ACTIVE application with medical, permit (Nov 2026) and the given classes. */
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

  /** Sends a command, acknowledging the warnings it returns (if any). */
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

  async function schedule(
    token: string,
    st: Student,
    classes: { code: string; date: string; extra?: object }[],
    requestId: string = crypto.randomUUID(),
  ) {
    return acknowledging((extra) =>
      h.post(token, `${base(st.id)}/schedule`, {
        requestId,
        classes: classes.map((c) => ({
          applicationVehicleClassId: st.classId(c.code),
          scheduledDate: c.date,
          ...c.extra,
        })),
        ...extra,
      }),
    );
  }

  /** The attempt of a class in an overview's history. */
  const attemptOf = (
    body: { history: { items: Attempt[] } },
    code: string,
    status?: string,
  ) =>
    body.history.items.find(
      (a) => a.vehicleClassCode === code && (!status || a.status === status),
    )!;
  const classOf = (body: { classes: ClassRow[] }, code: string) =>
    body.classes.find((c) => c.vehicleClassCode === code)!;
  const overview = async (token: string, id: string) =>
    (await h.get(token, base(id)).expect(200)).body;
  const external = { source: 'EXTERNAL', registrationNumber: 'cab 1234' };

  it('schedules several classes, retries safely and refuses a second open appointment', async () => {
    const s = await h.school();
    const st = await ready(s, { classes: ['A', 'B', 'B1'] });

    // Readiness for the date: warnings only (training, written test), no "eligible".
    const readiness = (
      await h
        .get(s.owner, `${base(st.id)}/readiness?date=2027-03-10`)
        .expect(200)
    ).body;
    expect(readiness.evaluatedForDate).toBe('2027-03-10');
    expect(readiness.classes).toHaveLength(3);
    expect(JSON.stringify(readiness)).not.toContain('eligible');
    for (const c of readiness.classes) expect(c.blockers).toEqual([]);

    // Without acknowledging the warnings: refused.
    const requestId = crypto.randomUUID();
    const refused = await h
      .post(s.owner, `${base(st.id)}/schedule`, {
        requestId,
        classes: [
          {
            applicationVehicleClassId: st.classId('A'),
            scheduledDate: '2027-03-10',
          },
        ],
      })
      .expect(409);
    expect(refused.body.code).toBe('PRACTICAL_TEST_ACKNOWLEDGEMENT_REQUIRED');

    const done = await schedule(
      s.owner,
      st,
      [
        {
          code: 'A',
          date: '2027-03-10',
          extra: { location: 'Werahera', reportingTime: '07:30' },
        },
        { code: 'B', date: '2027-03-10', extra: { examinerName: 'Mr. Silva' } },
        { code: 'B1', date: '2027-03-12' },
      ],
      requestId,
    );
    expect(done.status).toBe(201);
    expect(done.body.attemptIds).toHaveLength(3);
    const ov = done.body.practicalTests;
    expect(classOf(ov, 'A').summaryCode).toBe('SCHEDULED');
    expect(attemptOf(ov, 'A')).toMatchObject({
      status: 'SCHEDULED',
      attendance: 'PENDING',
      scheduledDate: '2027-03-10',
      location: 'Werahera',
      reportingTime: '07:30',
      appointmentNumber: 1,
    });
    expect(attemptOf(ov, 'B').examinerName).toBe('Mr. Silva');
    expect(ov.summary).toMatchObject({
      requiredClasses: 3,
      passedClasses: 0,
      prerequisiteMet: false,
    });

    // The same request again: the same attempts, nothing new.
    const again = await schedule(
      s.owner,
      st,
      [
        { code: 'A', date: '2027-03-10' },
        { code: 'B', date: '2027-03-10' },
        { code: 'B1', date: '2027-03-12' },
      ],
      requestId,
    );
    expect(again.status).toBeLessThan(300);
    expect([...again.body.attemptIds].sort()).toEqual(
      [...done.body.attemptIds].sort(),
    );
    expect(await h.prisma.practicalTestAttempt.count()).toBe(3);

    // A new request for a class that already has an open appointment.
    const dup = await schedule(s.owner, st, [
      { code: 'A', date: '2027-03-15' },
    ]);
    expect(dup.status).toBe(409);
    expect(JSON.stringify(dup.body)).toContain('UNRESOLVED_ATTEMPT_EXISTS');

    // Past dates are refused.
    const past = await schedule(s.owner, st, [
      { code: 'A', date: '2027-03-07' },
    ]);
    expect(past.status).toBeGreaterThanOrEqual(400);
  });

  it('refuses scheduling for a draft application or a class with no learner permit', async () => {
    const s = await h.school();
    const draft = await h.student(s, { classes: ['B'] });
    const res = await schedule(s.owner, draft, [
      { code: 'B', date: '2027-03-10' },
    ]);
    expect(res.status).toBe(409);

    const noPermit = await h.student(s, { classes: ['B'], permit: false });
    await h.prisma.licenceApplication.update({
      where: { id: noPermit.id },
      data: { status: 'ACTIVE', activatedAt: new Date() },
    });
    const blocked = await schedule(s.owner, noPermit, [
      { code: 'B', date: '2027-03-10' },
    ]);
    expect(blocked.status).toBe(409);
    expect(blocked.body.code).not.toBe(
      'PRACTICAL_TEST_ACKNOWLEDGEMENT_REQUIRED',
    );
    expect(await h.prisma.practicalTestAttempt.count()).toBe(0);
  });

  it('runs a trial day: check-in, a failure with a fee, a reattempt and a pass completing the class', async () => {
    const s = await h.school();
    const st = await ready(s, { classes: ['A', 'B'] });
    const carId = await h.vehicle(s, { vehicleClass: 'B' });
    await schedule(s.owner, st, [
      { code: 'A', date: '2027-03-10' },
      { code: 'B', date: '2027-03-10' },
    ]);
    let ov = await overview(s.owner, st.id);
    const a1 = attemptOf(ov, 'A');
    const b1 = attemptOf(ov, 'B');

    // Not before the trial day.
    await h
      .post(s.owner, `${T}/check-in`, { attemptIds: [a1.id, b1.id] })
      .expect(409)
      .expect(h.code('PRACTICAL_TEST_NOT_YET_DUE'));

    h.clock.current = at('08:00', 2); // Wednesday 10 March

    // The branch's trial day list, grouped by applicant.
    const day = (
      await h
        .http()
        .get(T)
        .set(h.bearer(s.owner))
        .set('X-Branch-Id', s.branchId)
        .expect(200)
    ).body;
    expect(day.from).toBe('2027-03-10');
    expect(day.items).toHaveLength(1);
    expect(day.items[0].attempts).toHaveLength(2);

    // A QR scan finds the candidate card for the day (photo, classes).
    const card = (
      await h
        .http()
        .post(`${T}/lookup`)
        .set(h.bearer(s.owner))
        .set('X-Branch-Id', s.branchId)
        .send({ code: st.scanIdentifier })
        .expect(200)
    ).body;
    expect(card.scheduledOnDate).toBe(true);
    expect(card.application.id).toBe(st.id);
    expect(card.attempts).toHaveLength(2);

    // Check in both classes at once.
    await h
      .post(s.owner, `${T}/check-in`, { attemptIds: [a1.id, b1.id] })
      .expect(200);
    ov = await overview(s.owner, st.id);
    expect(attemptOf(ov, 'A').attendance).toBe('PRESENT');
    // Present: no longer markable absent.
    await h
      .post(s.owner, `${T}/${a1.id}/mark-absent`, {})
      .expect(409)
      .expect(h.code('PRACTICAL_TEST_APPLICANT_PRESENT'));

    // A failed with a re-examination fee, recorded in the same command.
    const { financialSequence } = (
      await h
        .get(s.owner, `/tenant/licence-applications/${st.id}/financial-summary`)
        .expect(200)
    ).body;
    const failed = await h
      .post(s.owner, `${T}/${a1.id}/result`, {
        result: 'FAILED',
        expectedVersion: attemptOf(ov, 'A').version,
        actualTestDate: '2027-03-10',
        confirmExaminationConducted: true,
        vehicle: external,
        examinerName: 'Mr. Perera',
        reExaminationFee: {
          amount: '2500',
          expectedFinancialSequence: financialSequence,
        },
      })
      .expect(200);
    const aFailed = attemptOf(failed.body.practicalTests, 'A');
    expect(aFailed).toMatchObject({
      status: 'COMPLETED',
      result: 'FAILED',
      examinerName: 'Mr. Perera',
      vehicle: { source: 'EXTERNAL', registrationNumber: 'CAB 1234' },
    });
    expect(aFailed.reExaminationFee).toBeTruthy();
    expect(classOf(failed.body.practicalTests, 'A').summaryCode).toBe(
      'FOLLOW_UP',
    );
    // The same result again is a no-op; a different one is refused.
    await h
      .post(s.owner, `${T}/${a1.id}/result`, {
        result: 'FAILED',
        expectedVersion: aFailed.version,
        actualTestDate: '2027-03-10',
        keepSelectedVehicle: true,
      })
      .expect(200);
    await h
      .post(s.owner, `${T}/${a1.id}/result`, {
        result: 'PASSED',
        expectedVersion: aFailed.version,
        keepSelectedVehicle: true,
      })
      .expect(409)
      .expect(h.code('PRACTICAL_TEST_RESULT_ALREADY_RECORDED'));
    // One fee per failed attempt.
    const fs2 = (
      await h
        .get(s.owner, `/tenant/licence-applications/${st.id}/financial-summary`)
        .expect(200)
    ).body.financialSequence;
    await h
      .post(s.owner, `${T}/${a1.id}/re-examination-fee`, {
        amount: '2500',
        expectedFinancialSequence: fs2,
      })
      .expect(409)
      .expect(h.code('PRACTICAL_TEST_REEXAM_FEE_ALREADY_RECORDED'));

    // B passed on the school's car: the class is completed.
    const bNow = attemptOf(ov, 'B');
    const passed = await h
      .post(s.owner, `${T}/${b1.id}/result`, {
        result: 'PASSED',
        expectedVersion: bNow.version,
        actualTestDate: '2027-03-10',
        confirmExaminationConducted: true,
        vehicle: { source: 'SCHOOL_MANAGED', vehicleId: carId },
      })
      .expect(200);
    expect(passed.body.reviewRequired).toBe(false);
    expect(classOf(passed.body.practicalTests, 'B')).toMatchObject({
      summaryCode: 'PASSED',
      classStatus: 'COMPLETED',
    });
    expect(passed.body.practicalTests.summary).toMatchObject({
      passedClasses: 1,
      requiredClasses: 2,
      prerequisiteMet: false,
    });
    const avc = await h.prisma.applicationVehicleClass.findUniqueOrThrow({
      where: { id: st.classId('B') },
    });
    expect(avc.status).toBe('COMPLETED');
    // The application itself is not completed here (Chunk 16).
    expect(
      (
        await h.prisma.licenceApplication.findUniqueOrThrow({
          where: { id: st.id },
        })
      ).status,
    ).toBe('ACTIVE');
    // A passed class cannot be scheduled again.
    const repeat = await schedule(s.owner, st, [
      { code: 'B', date: '2027-03-20' },
    ]);
    expect(repeat.status).toBe(409);
    expect(JSON.stringify(repeat.body)).toContain('ALREADY_PASSED');

    // The A reattempt: number 2, then a pass completes the summary.
    await schedule(s.owner, st, [{ code: 'A', date: '2027-03-11' }]);
    ov = await overview(s.owner, st.id);
    const a2 = attemptOf(ov, 'A', 'SCHEDULED');
    expect(a2.appointmentNumber).toBe(2);
    h.clock.current = at('08:00', 3);
    const final = await h
      .post(s.owner, `${T}/${a2.id}/result`, {
        result: 'PASSED',
        expectedVersion: a2.version,
        actualTestDate: '2027-03-11',
        confirmExaminationConducted: true,
        vehicle: external,
      })
      .expect(200);
    expect(final.body.practicalTests.summary).toMatchObject({
      status: 'COMPLETED',
      passedClasses: 2,
      prerequisiteMet: true,
    });
    // History is kept: both A attempts remain.
    expect(
      final.body.practicalTests.history.items.filter(
        (a: Attempt) => a.vehicleClassCode === 'A',
      ),
    ).toHaveLength(2);

    // The stage list shows the class position.
    const stages = (
      await h
        .get(s.owner, `/tenant/licence-applications/${st.id}/stages`)
        .expect(200)
    ).body.items as {
      stageType: string;
      vehicleClass: { code: string } | null;
      progressStatus: string;
      practicalTest?: { class: ClassRow };
    }[];
    const bStage = stages.find(
      (x) => x.stageType === 'PRACTICAL_TEST' && x.vehicleClass?.code === 'B',
    )!;
    expect(bStage.progressStatus).toBe('COMPLETED');
    expect(bStage.practicalTest?.class.summaryCode).toBe('PASSED');
  });

  it('refuses a stale result and needs the vehicle confirmed', async () => {
    const s = await h.school();
    const st = await ready(s, { classes: ['B'] });
    await schedule(s.owner, st, [{ code: 'B', date: '2027-03-08' }]);
    const a = attemptOf(await overview(s.owner, st.id), 'B');
    await h
      .post(s.owner, `${T}/${a.id}/details`, { location: 'Kandy DMT' })
      .expect(200);
    // The version shown before the details change is stale now.
    await h
      .post(s.owner, `${T}/${a.id}/result`, {
        result: 'PASSED',
        expectedVersion: a.version,
        actualTestDate: '2027-03-08',
        confirmExaminationConducted: true,
        vehicle: external,
      })
      .expect(409)
      .expect(h.code('PRACTICAL_TEST_STALE_REVISION'));
    const fresh = attemptOf(await overview(s.owner, st.id), 'B');
    expect(fresh.location).toBe('Kandy DMT');
    await h
      .post(s.owner, `${T}/${a.id}/result`, {
        result: 'PASSED',
        expectedVersion: fresh.version,
        actualTestDate: '2027-03-08',
        confirmExaminationConducted: true,
      })
      .expect(h.code('PRACTICAL_TEST_VEHICLE_CONFIRMATION_REQUIRED'));
    await h
      .post(s.owner, `${T}/${a.id}/result`, {
        result: 'PASSED',
        expectedVersion: fresh.version,
        actualTestDate: '2027-03-08',
        vehicle: external,
      })
      .expect(h.code('PRACTICAL_TEST_ATTEMPT_NOT_CONDUCTED'));
  });

  it('lets an instructor record a result without any assignment or qualification check', async () => {
    const s = await h.school();
    const st = await ready(s, { classes: ['B'] });
    const instructor = await h.staff(s, 'INSTRUCTOR');
    await schedule(s.owner, st, [{ code: 'B', date: '2027-03-08' }]);
    const a = attemptOf(await overview(s.owner, st.id), 'B');
    // Instructors don't schedule.
    await h
      .post(instructor.token, `${T}/${a.id}/cancel`, { reason: 'x' })
      .expect(403);
    const res = await h
      .post(instructor.token, `${T}/${a.id}/result`, {
        result: 'FAILED',
        expectedVersion: a.version,
        actualTestDate: '2027-03-08',
        confirmExaminationConducted: true,
        vehicle: external,
      })
      .expect(200);
    const detail = (await h.get(s.owner, `${T}/${a.id}`).expect(200)).body;
    expect(detail.resultRecorded.by.id).toBe(instructor.id);
    // No money for staff without finance view.
    expect(attemptOf(res.body.practicalTests, 'B')).not.toHaveProperty(
      'reExaminationFee',
    );
  });

  it('records a pass as review required when the applicant’s own vehicle was needed', async () => {
    const s = await h.school();
    const st = await ready(s, {
      classes: ['B'],
      restrictions: [{ restrictionType: 'APPLICANT_OWNED_VEHICLE_REQUIRED' }],
    });
    await schedule(s.owner, st, [{ code: 'B', date: '2027-03-08' }]);
    let ov = await overview(s.owner, st.id);
    const a = attemptOf(ov, 'B');

    // The trial-day card shows the requirement.
    const card = (
      await h
        .get(s.owner, `${base(st.id)}/trial-day?date=2027-03-08`)
        .expect(200)
    ).body;
    expect(JSON.stringify(card.classes)).toContain(
      'APPLICANT_OWNED_VEHICLE_REQUIRED',
    );

    const res = await h
      .post(s.owner, `${T}/${a.id}/result`, {
        result: 'PASSED',
        expectedVersion: a.version,
        actualTestDate: '2027-03-08',
        confirmExaminationConducted: true,
        vehicle: external,
      })
      .expect(200);
    expect(res.body.reviewRequired).toBe(true);
    ov = res.body.practicalTests;
    expect(classOf(ov, 'B')).toMatchObject({
      summaryCode: 'REVIEW_REQUIRED',
      classStatus: 'ACTIVE',
      effectivePass: null,
    });
    expect(attemptOf(ov, 'B').review?.reason).toBe('VEHICLE_REQUIREMENT_UNMET');

    // Front desk can't resolve; a manager can (audited).
    const desk = await h.staff(s, 'FRONT_DESK');
    await h
      .post(desk.token, `${T}/${a.id}/resolve-review`, { notes: 'ok' })
      .expect(403);
    const resolved = await h
      .post(s.owner, `${T}/${a.id}/resolve-review`, {
        notes: 'Customer’s car confirmed with the examiner',
      })
      .expect(200);
    expect(classOf(resolved.body.practicalTests, 'B')).toMatchObject({
      summaryCode: 'PASSED',
      classStatus: 'COMPLETED',
    });

    // Raising a review again reopens the class.
    const raised = await h
      .post(s.owner, `${T}/${a.id}/review`, {
        reason: 'OTHER',
        notes: 'DMT queried the result',
      })
      .expect(200);
    expect(classOf(raised.body.practicalTests, 'B').classStatus).toBe('ACTIVE');
  });

  it('records absence and tests not conducted, and corrects a result', async () => {
    const s = await h.school();
    const st = await ready(s, { classes: ['A', 'B'] });
    await schedule(s.owner, st, [
      { code: 'A', date: '2027-03-08' },
      { code: 'B', date: '2027-03-08' },
    ]);
    let ov = await overview(s.owner, st.id);
    const a = attemptOf(ov, 'A');
    const b = attemptOf(ov, 'B');
    await h
      .post(s.owner, `${T}/${a.id}/mark-absent`, { notes: 'Did not come' })
      .expect(200);
    await h
      .post(s.owner, `${T}/${b.id}/mark-not-conducted`, {
        reason: 'Examiner unavailable',
      })
      .expect(200);
    ov = await overview(s.owner, st.id);
    expect(attemptOf(ov, 'A').status).toBe('ABSENT');
    expect(attemptOf(ov, 'B').status).toBe('NOT_CONDUCTED');
    expect(classOf(ov, 'A').summaryCode).toBe('FOLLOW_UP');

    // The absence was a mistake: corrected to a pass (manager only).
    const desk = await h.staff(s, 'FRONT_DESK');
    await h
      .post(desk.token, `${T}/${a.id}/correct`, {
        expectedVersion: attemptOf(ov, 'A').version,
        reason: 'Wrong row',
        status: 'COMPLETED',
        result: 'PASSED',
        actualTestDate: '2027-03-08',
        vehicle: external,
      })
      .expect(403);
    const corrected = await h
      .post(s.owner, `${T}/${a.id}/correct`, {
        expectedVersion: attemptOf(ov, 'A').version,
        reason: 'Wrong row',
        status: 'COMPLETED',
        result: 'PASSED',
        actualTestDate: '2027-03-08',
        vehicle: external,
      })
      .expect(200);
    expect(classOf(corrected.body.practicalTests, 'A')).toMatchObject({
      summaryCode: 'PASSED',
      classStatus: 'COMPLETED',
    });
    const detail = (await h.get(s.owner, `${T}/${a.id}`).expect(200)).body;
    expect(detail.lastCorrected).toBeTruthy();
    expect(detail.history.map((e: { kind: string }) => e.kind)).toContain(
      'RESULT_CORRECTED',
    );

    // And back to a failure: the class reopens.
    const back = await h
      .post(s.owner, `${T}/${a.id}/correct`, {
        expectedVersion: detail.version,
        reason: 'DMT sheet says failed',
        status: 'COMPLETED',
        result: 'FAILED',
      })
      .expect(200);
    expect(classOf(back.body.practicalTests, 'A').classStatus).toBe('ACTIVE');
  });

  it('a pass cancels the student’s upcoming practical training for the class', async () => {
    const s = await h.school();
    const st = await ready(s, { classes: ['B'] });
    const who = await h.instructor(s);
    const car = await h.vehicle(s, { vehicleClass: 'B' });
    const session = await h.accepted(s, who, car, {
      from: at('09:00', 5),
      to: at('11:00', 5),
    });
    await h.enrol(s.owner, session, st.id);

    await schedule(s.owner, st, [{ code: 'B', date: '2027-03-08' }]);
    const a = attemptOf(await overview(s.owner, st.id), 'B');
    await h
      .post(s.owner, `${T}/${a.id}/result`, {
        result: 'PASSED',
        expectedVersion: a.version,
        actualTestDate: '2027-03-08',
        confirmExaminationConducted: true,
        vehicle: { source: 'SCHOOL_MANAGED', vehicleId: car },
      })
      .expect(200);
    const booking =
      await h.prisma.practicalTrainingParticipant.findFirstOrThrow({
        where: { applicationId: st.id },
      });
    expect(booking.attendanceStatus).toBe('CANCELLED');
    // The session itself stays.
    expect(
      (
        await h.prisma.practicalTrainingSession.findUniqueOrThrow({
          where: { id: session },
        })
      ).status,
    ).not.toBe('CANCELLED');
  });

  it('cancels planned tests when a class is withdrawn or the application is closed', async () => {
    const s = await h.school();
    const st = await ready(s, { classes: ['A', 'B'] });
    await schedule(s.owner, st, [
      { code: 'A', date: '2027-03-12' },
      { code: 'B', date: '2027-03-12' },
    ]);
    const { financialSequence } = (
      await h
        .get(s.owner, `/tenant/licence-applications/${st.id}/financial-summary`)
        .expect(200)
    ).body;
    await h
      .post(s.owner, `/tenant/licence-applications/${st.id}/class-amendments`, {
        expectedFinancialSequence: financialSequence,
        reason: 'Customer request',
        withdraw: ['A'],
        price: { unchanged: true },
      })
      .expect(201);
    let ov = await overview(s.owner, st.id);
    expect(attemptOf(ov, 'A').status).toBe('CANCELLED');
    expect(classOf(ov, 'A').summaryCode).toBe('WITHDRAWN');
    expect(attemptOf(ov, 'B').status).toBe('SCHEDULED');
    expect(ov.summary.requiredClasses).toBe(1);

    expect((await h.cancelApplication(s, st.id)).status).toBe(200);
    ov = await overview(s.owner, st.id);
    expect(attemptOf(ov, 'B').status).toBe('CANCELLED');
  });

  it('reschedules and cancels a scheduled attempt, keeping the chain', async () => {
    const s = await h.school();
    const st = await ready(s, { classes: ['B'] });
    await schedule(s.owner, st, [{ code: 'B', date: '2027-03-10' }]);
    const a = attemptOf(await overview(s.owner, st.id), 'B');
    const res = await acknowledging((extra) =>
      h.post(s.owner, `${T}/${a.id}/reschedule`, {
        requestId: crypto.randomUUID(),
        reason: 'DMT moved the date',
        scheduledDate: '2027-03-15',
        ...extra,
      }),
    );
    expect(res.status).toBe(201);
    const ov = res.body.practicalTests;
    const next = attemptOf(ov, 'B', 'SCHEDULED');
    expect(next).toMatchObject({
      scheduledDate: '2027-03-15',
      rescheduledFromAttemptId: a.id,
      appointmentNumber: 2,
    });
    expect(attemptOf(ov, 'B', 'CANCELLED').id).toBe(a.id);
    await h
      .post(s.owner, `${T}/${next.id}/cancel`, { reason: 'Customer abroad' })
      .expect(200);
    expect(classOf(await overview(s.owner, st.id), 'B').summaryCode).toBe(
      'NOT_SCHEDULED',
    );
  });

  it('lists follow-ups: overdue, awaiting results and classes not scheduled', async () => {
    const s = await h.school();
    const overdue = await ready(s, { classes: ['B'] });
    const unscheduled = await ready(s, { classes: ['B'] });
    await schedule(s.owner, overdue, [{ code: 'B', date: '2027-03-08' }]);
    h.clock.current = at('08:00', 1);
    const list = async (mode: string) =>
      (
        await h
          .http()
          .get(`${T}/follow-ups?mode=${mode}`)
          .set(h.bearer(s.owner))
          .set('X-Branch-Id', s.branchId)
          .expect(200)
      ).body;
    const o = await list('OVERDUE');
    expect(o.attempts.map((a: Attempt) => a.applicationId)).toEqual([
      overdue.id,
    ]);
    const n = await list('NOT_SCHEDULED');
    expect(
      n.classes.map((c: { application: { id: string } }) => c.application.id),
    ).toEqual([unscheduled.id]);
    // Overdue is never turned into an absence.
    expect(
      (await h.prisma.practicalTestAttempt.findFirstOrThrow()).status,
    ).toBe('SCHEDULED');
  });

  it('keeps branches and tenants apart, and the lookup reveals nothing extra', async () => {
    const s = await h.school();
    const st = await ready(s, { classes: ['B'] });
    await schedule(s.owner, st, [{ code: 'B', date: '2027-03-09' }]);
    const a = attemptOf(await overview(s.owner, st.id), 'B');

    // Another branch's front desk.
    const other = await h.branch(s, 'Kandy');
    const desk = await h.staff(s, 'FRONT_DESK', { branchIds: [other] });
    await h.get(desk.token, `${T}/${a.id}`).expect(404);
    await h.get(desk.token, base(st.id)).expect(404);
    await h
      .post(desk.token, `${T}/${a.id}/cancel`, { reason: 'x' })
      .expect(404);
    const lookup = await h
      .http()
      .post(`${T}/lookup`)
      .set(h.bearer(desk.token))
      .set('X-Branch-Id', other)
      .send({ code: st.scanIdentifier })
      .expect(404);
    expect(JSON.stringify(lookup.body)).not.toContain(st.id);

    // Another school.
    const s2 = await h.school('DS2');
    await h.get(s2.owner, `${T}/${a.id}`).expect(404);
    await h.post(s2.owner, `${T}/check-in`, { attemptIds: [a.id] }).expect(404);

    // Found but not on this date: the other open appointment is shown.
    const card = (
      await h
        .http()
        .post(`${T}/lookup`)
        .set(h.bearer(s.owner))
        .set('X-Branch-Id', s.branchId)
        .send({ code: st.scanIdentifier })
        .expect(200)
    ).body;
    expect(card.scheduledOnDate).toBe(false);
    expect(card.otherAppointments).toHaveLength(1);
    expect(card.otherAppointments[0].scheduledDate).toBe('2027-03-09');
  });

  it('a correction to a pass gets the same review as a recorded pass (on hold)', async () => {
    const s = await h.school();
    const st = await ready(s, { classes: ['B'] });
    await schedule(s.owner, st, [{ code: 'B', date: '2027-03-08' }]);
    const a = attemptOf(await overview(s.owner, st.id), 'B');
    await h
      .post(s.owner, `${T}/${a.id}/mark-conducted`, {
        actualTestDate: '2027-03-08',
      })
      .expect(200);
    await h.prisma.licenceApplication.update({
      where: { id: st.id },
      data: {
        status: 'ON_HOLD',
        heldAt: new Date(),
        holdReason: 'Awaiting documents',
      },
    });
    const awaiting = attemptOf(await overview(s.owner, st.id), 'B');
    expect(awaiting.status).toBe('AWAITING_RESULT');
    expect((awaiting.actions as { canCorrect: boolean }).canCorrect).toBe(true);
    const res = await h
      .post(s.owner, `${T}/${a.id}/correct`, {
        expectedVersion: awaiting.version,
        reason: 'Entered via correction',
        status: 'COMPLETED',
        result: 'PASSED',
        vehicle: external,
      })
      .expect(200);
    expect(res.body.reviewRequired).toBe(true);
    const ov = res.body.practicalTests;
    expect(attemptOf(ov, 'B').review?.reason).toBe('APPLICATION_NOT_ACTIVE');
    expect(classOf(ov, 'B')).toMatchObject({
      summaryCode: 'REVIEW_REQUIRED',
      classStatus: 'ACTIVE',
    });
  });

  it('refuses mixed check-ins and bulk details across branches', async () => {
    const s = await h.school();
    const one = await ready(s, { classes: ['B'] });
    const two = await ready(s, { classes: ['B'] });
    const kandy = await h.branch(s, 'Kandy');
    const far = await ready(s, { classes: ['B'], branchId: kandy });
    for (const st of [one, two, far]) {
      await schedule(s.owner, st, [{ code: 'B', date: '2027-03-08' }]);
    }
    const idOf = async (st: Student) =>
      attemptOf(await overview(s.owner, st.id), 'B').id;
    const [a1, a2, a3] = [await idOf(one), await idOf(two), await idOf(far)];
    await h
      .post(s.owner, `${T}/check-in`, { attemptIds: [a1, a2] })
      .expect(h.code('PRACTICAL_TEST_CHECK_IN_MIXED'));
    await h
      .http()
      .post(`${T}/details`)
      .set(h.bearer(s.owner))
      .set('X-Branch-Id', s.branchId)
      .send({ attemptIds: [a1, a3], location: 'Werahera' })
      .expect(404);
    // Nothing changed (all or nothing).
    expect(
      (
        await h.prisma.practicalTestAttempt.findUniqueOrThrow({
          where: { id: a1 },
        })
      ).location,
    ).toBeNull();
    await h
      .http()
      .post(`${T}/details`)
      .set(h.bearer(s.owner))
      .set('X-Branch-Id', s.branchId)
      .send({ attemptIds: [a1, a2], location: 'Werahera' })
      .expect(200);
    expect(
      await h.prisma.practicalTestAttempt.count({
        where: { location: 'Werahera' },
      }),
    ).toBe(2);
  });
});

interface Attempt {
  id: string;
  applicationId: string;
  vehicleClassCode: string;
  status: string;
  version: number;
  appointmentNumber: number;
  review: { reason: string } | null;
  [key: string]: unknown;
}

interface ClassRow {
  vehicleClassCode: string;
  summaryCode: string;
  classStatus: string;
  [key: string]: unknown;
}
