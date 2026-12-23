import { at, practicalHarness } from '../support/practical-harness.js';

describe('Practical training: driving and assessment (e2e)', () => {
  const h = practicalHarness();
  const { P, post, get, code } = h;

  const classOf = async (token: string, applicationId: string, c: string) =>
    (await h.overview(token, applicationId)).classes.find(
      (x: { vehicleClass: { code: string } }) => x.vehicleClass.code === c,
    );

  it('lets one applicant drive in two overlapping sessions, one turn at a time (requirement example)', async () => {
    const s = await h.school();
    const kamal = await h.instructor(s);
    const nimal = await h.instructor(s);
    const bike = await h.vehicle(s, { vehicleClass: 'A' });
    const car = await h.vehicle(s);
    const student = await h.student(s);
    const sessionA = await h.accepted(s, kamal, bike, {
      code: 'A',
      from: at('08:00'),
      to: at('10:00'),
    });
    const sessionB = await h.accepted(s, nimal, car);
    const inA = await h.enrol(s.owner, sessionA, student.id);
    const booked = await h.acknowledging((extra) =>
      post(s.owner, `${P}/sessions/${sessionB}/participants`, {
        requestId: crypto.randomUUID(),
        applicationId: student.id,
        ...extra,
      }),
    );
    const inB = h.bookingOf(booked.response.body, student.id);

    h.clock.current = at('08:00');
    await post(kamal.token, `${P}/sessions/${sessionA}/start`, {
      odometerKm: 50_000,
    }).expect(200);
    h.clock.current = at('08:20');
    await post(nimal.token, `${P}/sessions/${sessionB}/start`, {
      odometerKm: 50_000,
    }).expect(200);

    h.clock.current = at('08:25');
    const requestId = crypto.randomUUID();
    const turnsA = `${P}/sessions/${sessionA}/participants/${inA}/turns`;
    const turnsB = `${P}/sessions/${sessionB}/participants/${inB}/turns`;
    const started = (
      await post(kamal.token, turnsA, { requestId, markAttended: true }).expect(
        201,
      )
    ).body;
    const turnA = started.participants[0].activeTurn.id as string;
    await post(kamal.token, turnsA, { requestId }).expect(201);
    expect(await h.prisma.practicalTrainingActivity.count()).toBe(1);

    h.clock.current = at('08:40');
    await post(nimal.token, turnsB, {
      requestId: crypto.randomUUID(),
      markAttended: true,
    }).expect(409);
    // The refused start recorded nothing.
    expect(
      (await get(s.owner, `${P}/sessions/${sessionB}`)).body.participants[0],
    ).toMatchObject({ attendanceStatus: 'PENDING', activeTurn: null });
    await post(kamal.token, `${P}/sessions/${sessionA}/complete`, {
      odometerKm: 50_010,
    })
      .expect(409)
      .expect(code('DRIVING_TURN_IN_PROGRESS'));

    h.clock.current = at('08:45');
    await post(kamal.token, `${turnsA}/${turnA}/end`).expect(200);
    h.clock.current = at('08:50');
    await post(kamal.token, `${turnsA}/${turnA}/end`).expect(200); // retry

    h.clock.current = at('09:20');
    const second = (
      await post(nimal.token, turnsB, {
        requestId: crypto.randomUUID(),
        markAttended: true,
      }).expect(201)
    ).body;
    h.clock.current = at('09:40');
    await post(
      nimal.token,
      `${turnsB}/${second.participants[0].activeTurn.id}/end`,
    ).expect(200);

    const overview = await h.overview(s.owner, student.id);
    expect(overview.totals).toEqual({ drivingTurns: 2, drivingSeconds: 2400 });
    for (const c of overview.classes) {
      expect(c.currentCycleTotals.drivingSeconds).toBe(1200);
    }
    expect((await get(s.owner, `${P}/sessions/${sessionA}`)).body.status).toBe(
      'IN_PROGRESS',
    );
  });

  it('completes a class only by the instructor’s SUFFICIENT assessment, and reopens it', async () => {
    const s = await h.school();
    const kamal = await h.instructor(s);
    const car = await h.vehicle(s);
    const student = await h.student(s, { classes: ['B'] });
    const drive = async (day: number, outcome: string, km: number) => {
      const session = await h.accepted(s, kamal, car, {
        from: at('09:00', day),
        to: at('10:00', day),
      });
      const booking = await h.enrol(s.owner, session, student.id);
      const url = `${P}/sessions/${session}`;
      h.clock.current = at('09:00', day);
      await post(kamal.token, `${url}/start`, { odometerKm: km }).expect(200);
      const turns = `${url}/participants/${booking}/turns`;
      const { body } = await post(kamal.token, turns, {
        requestId: crypto.randomUUID(),
        markAttended: true,
      }).expect(201);
      h.clock.current = at('09:30', day);
      await post(
        kamal.token,
        `${turns}/${body.participants[0].activeTurn.id}/end`,
      ).expect(200);
      h.clock.current = at('10:00', day);
      await post(kamal.token, `${url}/complete`, {
        odometerKm: km + 12,
      }).expect(200);
      expect((await classOf(s.owner, student.id, 'B')).summaryCode).toBe(
        'AWAITING_FEEDBACK',
      );
      // Only the instructor assesses; feedback is required.
      const assess = `${url}/participants/${booking}/outcome`;
      await post(s.owner, assess, { outcome, feedback: 'Good' }).expect(403);
      await post(kamal.token, assess, { outcome, feedback: '  ' }).expect(400);
      await post(kamal.token, assess, {
        outcome,
        feedback: `Feedback ${day}`,
      }).expect(200);
      await post(kamal.token, assess, { outcome, feedback: 'Again' })
        .expect(409)
        .expect(code('OUTCOME_ALREADY_RECORDED'));
      return { session, booking };
    };

    await drive(0, 'MORE_TRAINING_REQUIRED', 50_000);
    expect(await classOf(s.owner, student.id, 'B')).toMatchObject({
      progressStatus: 'IN_PROGRESS',
      summaryCode: 'FURTHER_TRAINING_REQUIRED',
      latestFeedback: 'Feedback 0',
    });
    const followUps = async () =>
      (
        await get(s.owner, `${P}/follow-ups`)
          .set('X-Branch-Id', s.branchId)
          .expect(200)
      ).body.counts;
    expect(await followUps()).toMatchObject({ FURTHER_TRAINING: 1 });

    const { session, booking } = await drive(1, 'SUFFICIENT', 50_100);
    expect(await h.overview(s.owner, student.id)).toMatchObject({
      overall: { status: 'COMPLETED', completed: 1, total: 1 },
      classes: [{ capabilities: { canReopen: true, canSchedule: false } }],
    });
    expect(await followUps()).toMatchObject({ FURTHER_TRAINING: 0 });
    const stages = await get(
      s.owner,
      `/tenant/licence-applications/${student.id}/stages`,
    ).expect(200);
    expect(
      stages.body.items.find(
        (i: { stageType: string }) => i.stageType === 'PRACTICAL_TRAINING',
      ),
    ).toMatchObject({
      progressStatus: 'COMPLETED',
      practical: { overall: { status: 'COMPLETED' }, currentCycle: 1 },
    });
    const next = await h.accepted(s, kamal, car, {
      from: at('09:00', 2),
      to: at('10:00', 2),
    });
    await post(s.owner, `${P}/sessions/${next}/participants`, {
      requestId: crypto.randomUUID(),
      applicationId: student.id,
    }).expect(409);

    // A correction with a reason; the earlier value stays in the history.
    const correct = `${P}/sessions/${session}/participants/${booking}/correct-outcome`;
    await post(kamal.token, correct, {
      outcome: 'MORE_TRAINING_REQUIRED',
      feedback: 'Not yet',
      reason: 'Wrong student',
    }).expect(403);
    await post(s.owner, correct, {
      outcome: 'MORE_TRAINING_REQUIRED',
      feedback: 'Not yet',
      reason: 'Wrong student',
    }).expect(200);
    expect((await classOf(s.owner, student.id, 'B')).progressStatus).toBe(
      'IN_PROGRESS',
    );
    await post(s.owner, correct, {
      outcome: 'SUFFICIENT',
      feedback: 'Sufficient after all',
      reason: 'It was the right student',
    }).expect(200);

    const reopen = `/tenant/licence-applications/${student.id}/vehicle-classes/${student.classId('B')}/practical-training/reopen`;
    await post(kamal.token, reopen, { reason: 'x' }).expect(403);
    const reopened = await post(s.owner, reopen, {
      reason: 'Failed the practical test',
    }).expect(200);
    expect(reopened.body.classes[0]).toMatchObject({
      currentCycle: 2,
      progressStatus: 'IN_PROGRESS',
      summaryCode: 'REOPENED',
      reopenings: [{ cycle: 2, reason: 'Failed the practical test' }],
      currentCycleTotals: { drivingSeconds: 0 },
      lifetimeTotals: { drivingSeconds: 3600 },
    });
    await post(s.owner, reopen, { reason: 'Twice' }).expect(409);
    await h.enrol(s.owner, next, student.id);
  });

  it('refuses a turn while anything recorded forbids driving', async () => {
    const s = await h.school();
    const kamal = await h.instructor(s);
    const manual = await h.vehicle(s, { transmission: 'MANUAL' });
    const session = await h.accepted(s, kamal, manual);
    const noPermit = await h.student(s, { permit: false });
    const noMedical = await h.student(s, { medical: false });
    const automaticOnly = await h.student(s, {
      restrictions: [{ restrictionType: 'AUTOMATIC_TRANSMISSION_ONLY' }],
    });
    const lenses = await h.student(s, {
      restrictions: [{ restrictionType: 'CORRECTIVE_LENSES_REQUIRED' }],
    });
    const bookings: Record<string, string> = {};
    for (const [name, st] of Object.entries({
      noPermit,
      noMedical,
      automaticOnly,
    })) {
      const { response } = await h.acknowledging((extra) =>
        post(s.owner, `${P}/sessions/${session}/participants`, {
          requestId: crypto.randomUUID(),
          applicationId: st.id,
          ...extra,
        }),
      );
      expect(response.status).toBe(201);
      bookings[name] = h.bookingOf(response.body, st.id);
    }
    bookings.lenses = await h.enrol(s.owner, session, lenses.id);
    h.clock.current = at('09:00');
    const url = `${P}/sessions/${session}`;
    const turn = (name: string, extra: object = {}) =>
      post(kamal.token, `${url}/participants/${bookings[name]}/turns`, {
        requestId: crypto.randomUUID(),
        markAttended: true,
        ...extra,
      });
    await turn('lenses').expect(409); // not started
    await post(kamal.token, `${url}/start`, { odometerKm: 50_000 }).expect(200);
    for (const name of ['noPermit', 'noMedical', 'automaticOnly']) {
      // A note about another licence never replaces a required permit.
      await turn(name, { existingLicenceNote: 'Saw a licence' })
        .expect(409)
        .expect(code('DRIVING_NOT_AUTHORIZED'));
    }
    const readiness = await get(kamal.token, `${url}/readiness`).expect(200);
    expect(
      readiness.body.items.find(
        (i: { participantId: string }) =>
          i.participantId === bookings.automaticOnly,
      ).drivingReadiness.conditions,
    ).toEqual(['AUTOMATIC_VEHICLE_REQUIRED']);
    expect(JSON.stringify(readiness.body)).not.toMatch(/permitNumber|amount/);
    // Lenses are shown to the instructor; they don't block.
    await turn('lenses').expect(201);
    // The front desk can't start a turn for the instructor.
    await post(s.owner, `${url}/participants/${bookings.lenses}/turns`, {
      requestId: crypto.randomUUID(),
    }).expect(403);

    // The permit recorded meanwhile: they may drive after the current turn.
    await h.permit(s, noPermit.id, [
      noPermit.classId('A'),
      noPermit.classId('B'),
    ]);
    await turn('noPermit').expect(409);
    const { body } = await get(kamal.token, url);
    const open = body.participants.find(
      (p: { activeTurn: unknown }) => p.activeTurn,
    );
    await post(
      kamal.token,
      `${url}/participants/${open.id}/turns/${open.activeTurn.id}/end`,
    ).expect(200);
    await turn('noPermit').expect(201);
  });

  it('records attendance, QR, walk-ins, no driving, and completion', async () => {
    const s = await h.school();
    const kamal = await h.instructor(s);
    const desk = await h.staff(s, 'FRONT_DESK');
    const car = await h.vehicle(s);
    const session = await h.accepted(s, kamal, car);
    const url = `${P}/sessions/${session}`;
    const [came, missed, walker, stranger] = [
      await h.student(s),
      await h.student(s),
      await h.student(s),
      await h.student(s, { classes: ['A'] }),
    ];
    const cameId = await h.enrol(s.owner, session, came.id);
    await h.enrol(s.owner, session, missed.id);
    const scan = (st: { scanIdentifier: string }, extra: object = {}) =>
      post(kamal.token, `${url}/scan`, { code: st.scanIdentifier, ...extra });
    await scan(came).expect(409); // before the start
    h.clock.current = at('09:05');
    await post(kamal.token, `${url}/start`, {})
      .expect(400)
      .expect(code('ODOMETER_REQUIRED'));
    await post(desk.token, `${url}/start`, { odometerKm: 50_000 }).expect(403);
    await post(kamal.token, `${url}/start`, {
      odometerException: 'Display broken',
    }).expect(200);
    await post(kamal.token, `${url}/start`, { odometerKm: 60_000 }).expect(200);

    expect((await scan(came).expect(200)).body).toMatchObject({
      result: 'ENROLLED',
      drivingReadiness: { clear: true },
    });
    expect((await scan(came, { checkIn: true })).body.result).toBe(
      'CHECKED_IN',
    );
    expect((await scan(came, { checkIn: true })).body.result).toBe(
      'ALREADY_CHECKED_IN',
    );
    expect((await scan(walker)).body).toMatchObject({
      result: 'NOT_ENROLLED',
      canWalkIn: true,
    });
    expect((await scan(stranger)).body).toMatchObject({
      result: 'NOT_ENROLLED',
      canWalkIn: false,
    });
    expect(await h.prisma.practicalTrainingParticipant.count()).toBe(2);
    await post(kamal.token, `${url}/walk-in`, {
      requestId: crypto.randomUUID(),
      code: walker.scanIdentifier,
      markAttended: true,
    }).expect(201);

    h.clock.current = at('10:30');
    const complete = (extra: object) =>
      post(kamal.token, `${url}/complete`, { odometerKm: 50_040, ...extra });
    await complete({}).expect(409).expect(code('PENDING_ATTENDANCE'));
    const refused = await complete({ markRemainingAbsent: true })
      .expect(409)
      .expect(code('NO_DRIVING_REASON_REQUIRED'));
    expect(JSON.stringify(refused.body)).toContain(cameId);
    const detail = (await get(kamal.token, url)).body;
    // The refused completion marked nobody absent.
    expect(
      detail.participants.filter(
        (p: { attendanceStatus: string }) => p.attendanceStatus === 'PENDING',
      ),
    ).toHaveLength(1);
    await post(kamal.token, `${url}/participants/${cameId}/no-driving`, {
      reason: 'Heavy rain',
    }).expect(200);
    const done = (
      await complete({
        markRemainingAbsent: true,
        noDrivingReasons: [
          {
            participantId: h.bookingOf(detail, walker.id),
            reason: 'Heavy rain',
          },
        ],
      }).expect(200)
    ).body;
    expect(done).toMatchObject({
      status: 'COMPLETED',
      odometer: { startKm: null, endKm: 50_040, distanceKm: null },
      counts: { attended: 2, absent: 1 },
    });
    await complete({}).expect(200); // retry
    expect((await classOf(s.owner, came.id, 'B')).summaryCode).toBe(
      'NEEDS_RESCHEDULING',
    );
    // Nobody who didn't drive is assessed.
    await post(kamal.token, `${url}/participants/${cameId}/outcome`, {
      outcome: 'SUFFICIENT',
      feedback: 'x',
    })
      .expect(409)
      .expect(code('PARTICIPANT_HAS_NOT_DRIVEN'));
    await post(s.owner, `${url}/participants/${cameId}/correct-attendance`, {
      status: 'ABSENT',
      reason: 'Scanned by mistake',
    }).expect(200);
    expect(
      (await classOf(s.owner, came.id, 'B')).currentCycleTotals,
    ).toMatchObject({ absent: 1, attended: 0 });
  });

  it('keeps vehicle, odometer and turn times right', async () => {
    const s = await h.school();
    const kamal = await h.instructor(s);
    const car = await h.vehicle(s);
    const kandy = await h.branch(s, 'Kandy');
    const student = await h.student(s);
    const session = await h.accepted(s, kamal, car);
    const booking = await h.enrol(s.owner, session, student.id);
    const url = `${P}/sessions/${session}`;
    h.clock.current = at('09:00');
    await post(kamal.token, `${url}/start`, { odometerKm: 49_000 }).expect(
      (r) => expect(r.status).toBeGreaterThanOrEqual(400),
    );
    await post(kamal.token, `${url}/start`, { odometerKm: 50_010 }).expect(200);
    await post(s.owner, `/tenant/vehicles/${car}/status`, {
      status: 'MAINTENANCE',
    })
      .expect(409)
      .expect(code('VEHICLE_IN_TRAINING'));
    await post(s.owner, `/tenant/vehicles/${car}/retire`)
      .expect(409)
      .expect(code('VEHICLE_IN_TRAINING'));
    const turns = `${url}/participants/${booking}/turns`;
    h.clock.current = at('09:10');
    const turn = (
      await post(kamal.token, turns, {
        requestId: crypto.randomUUID(),
        markAttended: true,
      }).expect(201)
    ).body.participants[0].activeTurn.id as string;
    // Closing the application is refused while they drive.
    const closing = await h.cancelApplication(s, student.id);
    expect(closing.status).toBe(409);
    expect(closing.body.code).toBe('APPLICANT_DRIVING_IN_PROGRESS');
    h.clock.current = at('09:40');
    await post(kamal.token, `${turns}/${turn}/end`).expect(200);
    await post(kamal.token, `${url}/complete`, { odometerKm: 50_005 }).expect(
      (r) => expect(r.status).toBeGreaterThanOrEqual(400),
    );
    h.clock.current = at('11:20');
    const done = await post(kamal.token, `${url}/complete`, {
      odometerKm: 50_035,
    }).expect(200);
    expect(done.body.odometer).toMatchObject({
      startKm: 50_010,
      endKm: 50_035,
      distanceKm: 25,
    });
    const vehicle = await get(s.owner, `/tenant/vehicles/${car}`);
    expect(JSON.stringify(vehicle.body)).toContain('50035');
    expect(
      await h.prisma.vehicleOdometerReading.count({
        where: { sourceId: session },
      }),
    ).toBe(2);

    const correct = `${turns}/${turn}/correct`;
    await post(s.owner, correct, {
      startedAt: at('08:30').toISOString(),
      endedAt: at('09:30').toISOString(),
      reason: 'Typo',
    })
      .expect(400)
      .expect(code('TURN_TIMES_INVALID'));
    await post(s.owner, correct, {
      startedAt: at('09:10').toISOString(),
      endedAt: at('09:30').toISOString(),
      reason: 'Forgot to stop the timer',
    }).expect(200);
    expect(
      (await classOf(s.owner, student.id, 'B')).currentCycleTotals
        .drivingSeconds,
    ).toBe(1200);
    // Free again afterwards.
    await post(s.owner, `/tenant/vehicles/${car}/transfer`, {
      branchId: kandy,
    }).expect(200);
  });

  it('follows class amendments and closure', async () => {
    const s = await h.school();
    const kamal = await h.instructor(s);
    const car = await h.vehicle(s);
    const student = await h.student(s);
    const session = await h.accepted(s, kamal, car);
    await h.enrol(s.owner, session, student.id);
    const base = `/tenant/licence-applications/${student.id}`;
    const amend = async (body: object) => {
      const { financialSequence } = (
        await get(s.owner, `${base}/financial-summary`).expect(200)
      ).body;
      await post(s.owner, `${base}/class-amendments`, {
        expectedFinancialSequence: financialSequence,
        reason: 'Customer asked',
        price: { unchanged: true },
        ...body,
      }).expect((r) => expect([200, 201]).toContain(r.status));
    };
    await amend({ withdraw: ['B'] });
    const detail = (await get(s.owner, `${P}/sessions/${session}`)).body;
    expect(detail.participants[0]).toMatchObject({
      attendanceStatus: 'CANCELLED',
    });
    expect(await classOf(s.owner, student.id, 'B')).toMatchObject({
      classStatus: 'WITHDRAWN',
      capabilities: { canSchedule: false },
    });
    await amend({ add: ['B'] });
    await h
      .acknowledging((extra) =>
        post(s.owner, `${P}/sessions/${session}/participants`, {
          requestId: crypto.randomUUID(),
          applicationId: student.id,
          ...extra,
        }),
      )
      .then((r) => {
        // The earlier permit must be reconfirmed for a class added back.
        expect(r.warnings).toEqual(['DRIVING_READINESS_REVIEW']);
        expect(r.response.status).toBe(201);
      });
    expect((await h.cancelApplication(s, student.id)).status).toBe(200);
    const after = (await get(s.owner, `${P}/sessions/${session}`)).body;
    expect(
      after.participants.every(
        (p: { attendanceStatus: string }) => p.attendanceStatus === 'CANCELLED',
      ),
    ).toBe(true);
    expect((await h.overview(s.owner, student.id)).classes[0]).toMatchObject({
      drivingReadiness: null,
      capabilities: { canSchedule: false, canReopen: false },
    });
  });

  it('drives on an existing licence only with the instructor’s confirmation', async () => {
    const s = await h.school();
    const kamal = await h.instructor(s);
    const lorry = await h.vehicle(s, { vehicleClass: 'C' });
    const student = await h.student(s, {
      type: 'EXTEND_HEAVY_CLASS',
      classes: ['C'],
      permit: false,
      existingLicence: {
        classes: [{ vehicleClassCode: 'C1', firstObtainedAt: '2018-01-01' }],
      },
    });
    const session = await h.accepted(s, kamal, lorry, { code: 'C' });
    const { response } = await h.acknowledging((extra) =>
      post(s.owner, `${P}/sessions/${session}/participants`, {
        requestId: crypto.randomUUID(),
        applicationId: student.id,
        ...extra,
      }),
    );
    const booking = h.bookingOf(response.body, student.id);
    h.clock.current = at('09:00');
    const url = `${P}/sessions/${session}`;
    await post(kamal.token, `${url}/start`, { odometerKm: 50_000 }).expect(200);
    const turn = (extra: object = {}) =>
      post(kamal.token, `${url}/participants/${booking}/turns`, {
        requestId: crypto.randomUUID(),
        markAttended: true,
        ...extra,
      });
    const note = { existingLicenceNote: 'Card B1234567 checked: C1, valid' };
    // Not decided yet whether a permit is needed: no note gets past that.
    await turn(note).expect(409).expect(code('DRIVING_NOT_AUTHORIZED'));
    const stages = (
      await get(s.owner, `/tenant/licence-applications/${student.id}/stages`)
    ).body.items as { id: string; stageType: string }[];
    const permit = stages.find((i) => i.stageType === 'LEARNER_PERMIT')!;
    await post(
      s.owner,
      `/tenant/licence-applications/${student.id}/stages/${permit.id}/determination`,
      { applicability: 'EXEMPT', notes: 'Confirmed with the DMT' },
    ).expect(200);
    await turn()
      .expect(409)
      .expect(code('EXISTING_LICENCE_CONFIRMATION_REQUIRED'));
    const started = await turn(note).expect(201);
    expect(started.body.participants[0].turns[0]).toMatchObject({
      authorization: 'EXISTING_LICENCE_CONFIRMED',
      existingLicenceNote: note.existingLicenceNote,
    });
    expect(
      await h.prisma.tenantAuditLog.count({
        where: { action: 'PRACTICAL_TURN_STARTED' },
      }),
    ).toBe(1);
  });

  it('shares the instructor between theory and practical training', async () => {
    const s = await h.school();
    const kamal = await h.instructor(s);
    const car = await h.vehicle(s);
    const student = await h.student(s);
    const practical = await h.accepted(s, kamal, car);
    const booking = await h.enrol(s.owner, practical, student.id);
    const T = '/tenant/theory-training';
    const theory = await h.acknowledging((extra) =>
      post(s.owner, `${T}/sessions`, {
        scheduledStartAt: at('09:30').toISOString(),
        scheduledEndAt: at('10:30').toISOString(),
        trainerTenantUserId: kamal.id,
        ...extra,
      }).set('X-Branch-Id', s.branchId),
    );
    expect(theory.warnings).toEqual(['INSTRUCTOR_SCHEDULE_OVERLAP']);
    expect(theory.response.status).toBe(201);
    const lesson = theory.response.body.id as string;
    const enrolled = await h.acknowledging((extra) =>
      post(s.owner, `${T}/sessions/${lesson}/participants`, {
        requestId: crypto.randomUUID(),
        applicationId: student.id,
        ...extra,
      }),
    );
    expect(enrolled.warnings).toEqual(['APPLICANT_SCHEDULE_OVERLAP']);
    expect(enrolled.response.status).toBe(201);

    h.clock.current = at('09:30');
    await post(kamal.token, `${P}/sessions/${practical}/start`, {
      odometerKm: 50_000,
    }).expect(200);
    const turns = `${P}/sessions/${practical}/participants/${booking}/turns`;
    const turn = () =>
      post(kamal.token, turns, {
        requestId: crypto.randomUUID(),
        markAttended: true,
      });
    const open = (await turn().expect(201)).body.participants[0].activeTurn.id;
    await post(kamal.token, `${T}/sessions/${lesson}/start`)
      .expect(409)
      .expect(code('INSTRUCTOR_DRIVING_IN_PROGRESS'));
    await post(kamal.token, `${turns}/${open}/end`).expect(200);
    await post(kamal.token, `${T}/sessions/${lesson}/start`).expect(200);
    await turn().expect(409).expect(code('INSTRUCTOR_TEACHING_THEORY'));
  });

  it('completes with the true reading after an odometer correction', async () => {
    const s = await h.school();
    const kamal = await h.instructor(s);
    const car = await h.vehicle(s);
    const session = await h.accepted(s, kamal, car);
    const url = `${P}/sessions/${session}`;
    h.clock.current = at('09:00');
    await post(kamal.token, `${url}/start`, { odometerKm: 59_000 }).expect(200);
    h.clock.current = at('09:30');
    await post(s.owner, `/tenant/vehicles/${car}/odometer/corrections`, {
      readingKm: 50_000,
      notes: 'Mistyped at the start',
    }).expect((r) => expect([200, 201]).toContain(r.status));
    h.clock.current = at('11:00');
    const done = await post(kamal.token, `${url}/complete`, {
      odometerKm: 50_031,
    }).expect(200);
    expect(done.body.odometer).toMatchObject({
      endKm: 50_031,
      distanceKm: null,
      corrected: true,
    });
  });

  it('confirms unusual start times', async () => {
    const s = await h.school();
    const kamal = await h.instructor(s);
    const session = await h.accepted(s, kamal, await h.vehicle(s), {
      from: at('09:00', 1),
      to: at('11:00', 1),
    });
    const { response, warnings } = await h.acknowledging((extra) =>
      post(kamal.token, `${P}/sessions/${session}/start`, {
        odometerKm: 50_000,
        ...extra,
      }),
    );
    expect(warnings).toEqual(['UNUSUAL_START_TIME']);
    expect(response.status).toBe(200);
  });

  it('never records attendance before the start through a walk-in retry', async () => {
    const s = await h.school();
    const kamal = await h.instructor(s);
    const session = await h.accepted(s, kamal, await h.vehicle(s));
    const student = await h.student(s);
    const requestId = crypto.randomUUID();
    await h.enrol(s.owner, session, student.id, { requestId });
    await post(s.owner, `${P}/sessions/${session}/walk-in`, {
      requestId,
      applicationId: student.id,
      markAttended: true,
    }).expect(409);
    expect(
      (await h.prisma.practicalTrainingParticipant.findFirstOrThrow())
        .attendanceStatus,
    ).toBe('PENDING');
  });

  it('keeps an assessment when the times of its turn are corrected', async () => {
    const s = await h.school();
    const kamal = await h.instructor(s);
    const student = await h.student(s);
    const session = await h.accepted(s, kamal, await h.vehicle(s));
    const booking = await h.enrol(s.owner, session, student.id);
    const url = `${P}/sessions/${session}`;
    const turns = `${url}/participants/${booking}/turns`;
    h.clock.current = at('09:00');
    await post(kamal.token, `${url}/start`, { odometerKm: 50_000 }).expect(200);
    const turn = (
      await post(kamal.token, turns, {
        requestId: crypto.randomUUID(),
        markAttended: true,
      }).expect(201)
    ).body.participants[0].activeTurn.id as string;
    h.clock.current = at('09:20');
    await post(kamal.token, `${turns}/${turn}/end`).expect(200);
    await post(kamal.token, `${url}/participants/${booking}/outcome`, {
      outcome: 'MORE_TRAINING_REQUIRED',
      feedback: 'Practise reversing',
    }).expect(200);
    h.clock.current = at('10:30');
    await post(s.owner, `${turns}/${turn}/correct`, {
      startedAt: at('09:00').toISOString(),
      endedAt: at('09:35').toISOString(),
      reason: 'Ended too early',
    }).expect(200);
    const detail = (await get(kamal.token, url)).body;
    expect(detail.participants[0].feedbackDue).toBe(false);
    expect(detail.counts.pendingFeedback).toBe(0);
    await post(s.owner, `${turns}/${turn}/correct`, {
      startedAt: at('09:25').toISOString(),
      endedAt: at('09:35').toISOString(),
      reason: 'Wrong',
    })
      .expect(400)
      .expect(code('TURN_TIMES_INVALID'));
  });
});
