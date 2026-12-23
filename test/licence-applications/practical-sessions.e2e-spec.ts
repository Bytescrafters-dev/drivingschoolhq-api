import { at, practicalHarness } from '../support/practical-harness.js';

describe('Practical training: sessions and bookings (e2e)', () => {
  const h = practicalHarness();
  const { P, post, put, patch, get, code } = h;

  it('plans a session, then the assigned instructor accepts its current details', async () => {
    const s = await h.school();
    const kamal = await h.instructor(s, { name: 'Kamal' });
    const car = await h.vehicle(s);
    const student = await h.student(s);
    const draft = (
      await h
        .create(s, {
          vehicleClassCode: 'B',
          scheduledStartAt: at('09:00').toISOString(),
          scheduledEndAt: at('11:00').toISOString(),
        })
        .expect(201)
    ).body;
    expect(draft).toMatchObject({
      label: 'AWAITING_VEHICLE',
      revision: 1,
      canAcceptBookings: false,
      bookingBlocker: 'VEHICLE_REQUIRED',
    });
    const url = `${P}/sessions/${draft.id}`;
    await put(s.owner, `${url}/vehicle`, { vehicleId: car }).expect(200);
    const offered = (
      await put(s.owner, `${url}/instructor`, {
        instructorProfileId: kamal.profileId,
      }).expect(200)
    ).body;
    expect(offered.label).toBe('AWAITING_ACCEPTANCE');

    // Nobody answers for the instructor, not even the owner.
    await post(s.owner, `${url}/accept`, { revision: offered.revision })
      .expect(403)
      .expect(code('ASSIGNED_INSTRUCTOR_ONLY'));
    await post(s.owner, `${url}/participants`, {
      requestId: crypto.randomUUID(),
      applicationId: student.id,
    }).expect(409);
    const accepted = (
      await post(kamal.token, `${url}/accept`, {
        revision: offered.revision,
      }).expect(200)
    ).body;
    expect(accepted).toMatchObject({
      label: 'OPEN_FOR_ENROLMENT',
      assignment: { status: 'ACCEPTED' },
    });
    const booking = await h.enrol(s.owner, draft.id, student.id);

    // A new time needs a new acceptance; the booking stays.
    const moved = (
      await patch(s.owner, url, {
        scheduledStartAt: at('10:00').toISOString(),
        scheduledEndAt: at('12:00').toISOString(),
      }).expect(200)
    ).body;
    expect(moved.label).toBe('AWAITING_ACCEPTANCE');
    expect(moved.revision).toBeGreaterThan(accepted.revision);
    expect(moved.participants).toEqual([
      expect.objectContaining({ id: booking, attendanceStatus: 'PENDING' }),
    ]);
    expect(
      (await get(kamal.token, `${P}/my-sessions?scope=awaiting`)).body.total,
    ).toBe(1);
    // An answer to the old details doesn't count.
    await post(kamal.token, `${url}/accept`, {
      revision: accepted.revision,
    }).expect(409);
    await post(kamal.token, `${url}/accept`, {
      revision: moved.revision,
    }).expect(200);

    await post(kamal.token, `${url}/withdraw-acceptance`, {
      revision: moved.revision,
      reason: 'Unwell',
    }).expect(200);
    const nimal = await h.instructor(s, { name: 'Nimal' });
    const replaced = (
      await put(s.owner, `${url}/instructor`, {
        instructorProfileId: nimal.profileId,
        reason: 'Kamal is unwell',
      }).expect(200)
    ).body;
    expect(replaced.assignments).toHaveLength(3);
    // The replaced instructor no longer sees it.
    await get(kamal.token, url).expect(404);
    await get(nimal.token, url).expect(200);
  });

  it('never double-books a vehicle, and refuses changes that take it away', async () => {
    const s = await h.school();
    const kamal = await h.instructor(s);
    const nimal = await h.instructor(s);
    const car = await h.vehicle(s);
    const kandy = await h.branch(s, 'Kandy');
    const session = await h.accepted(s, kamal, car);

    await h
      .create(s, {
        vehicleClassCode: 'B',
        scheduledStartAt: at('10:30').toISOString(),
        scheduledEndAt: at('12:00').toISOString(),
        vehicleId: car,
        instructorProfileId: nimal.profileId,
      })
      .expect(409)
      .expect(code('VEHICLE_RESERVED_FOR_TRAINING'));
    // Touching times are fine.
    await h
      .create(s, {
        vehicleClassCode: 'B',
        scheduledStartAt: at('11:00').toISOString(),
        scheduledEndAt: at('12:00').toISOString(),
        vehicleId: car,
      })
      .expect(201);

    await post(s.owner, `/tenant/vehicles/${car}/loans`, {
      branchId: kandy,
      startsAt: at('10:00').toISOString(),
      endsAt: at('15:00').toISOString(),
    })
      .expect(409)
      .expect(code('VEHICLE_RESERVED_FOR_TRAINING'));
    await post(s.owner, `/tenant/vehicles/${car}/retire`)
      .expect(409)
      .expect(code('VEHICLE_RESERVED_FOR_TRAINING'));
    await post(s.owner, `/tenant/vehicles/${car}/transfer`, { branchId: kandy })
      .expect(409)
      .expect(code('VEHICLE_RESERVED_FOR_TRAINING'));

    // A loan another day is fine; training then can't use the car here.
    await post(s.owner, `/tenant/vehicles/${car}/loans`, {
      branchId: kandy,
      startsAt: at('08:00', 1).toISOString(),
      endsAt: at('18:00', 1).toISOString(),
    }).expect(201);
    await h
      .create(s, {
        vehicleClassCode: 'B',
        scheduledStartAt: at('09:00', 1).toISOString(),
        scheduledEndAt: at('10:00', 1).toISOString(),
        vehicleId: car,
      })
      .expect(409);

    // Planned maintenance can still be recorded, and blocks the start.
    await post(s.owner, `/tenant/vehicles/${car}/status`, {
      status: 'MAINTENANCE',
    }).expect(200);
    expect((await get(s.owner, `${P}/sessions/${session}`)).body).toMatchObject(
      { label: 'NEEDS_REVIEW', canAcceptBookings: false },
    );
    h.clock.current = at('09:00');
    await post(kamal.token, `${P}/sessions/${session}/start`, {
      odometerKm: 50_010,
    }).expect(409);
  });

  it('warns about overlaps and capacity, and books once they are acknowledged', async () => {
    const s = await h.school();
    const kamal = await h.instructor(s);
    const [car, bike] = [
      await h.vehicle(s),
      await h.vehicle(s, { vehicleClass: 'A' }),
    ];
    const one = await h.student(s);
    const two = await h.student(s);
    const classB = await h.accepted(s, kamal, car, { capacity: 1 });
    // The same instructor at the same time: a warning, not a refusal.
    const overlapping = await h.acknowledging((extra) =>
      h.create(s, {
        vehicleClassCode: 'A',
        scheduledStartAt: at('08:00').toISOString(),
        scheduledEndAt: at('10:00').toISOString(),
        vehicleId: bike,
        instructorProfileId: kamal.profileId,
        ...extra,
      }),
    );
    expect(overlapping.warnings).toEqual(['INSTRUCTOR_SCHEDULE_OVERLAP']);
    expect(overlapping.response.status).toBe(201);
    const classA = overlapping.response.body.id as string;
    const accepting = await h.acknowledging((extra) =>
      post(kamal.token, `${P}/sessions/${classA}/accept`, {
        revision: 1,
        ...extra,
      }),
    );
    expect(accepting.response.status).toBe(200);

    await h.enrol(s.owner, classB, one.id);
    await post(s.owner, `${P}/sessions/${classB}/participants`, {
      requestId: crypto.randomUUID(),
      applicationId: one.id,
    }).expect(409);
    const full = await h.acknowledging((extra) =>
      post(s.owner, `${P}/sessions/${classB}/participants`, {
        requestId: crypto.randomUUID(),
        applicationId: two.id,
        ...extra,
      }),
    );
    expect(full.warnings).toEqual(['SESSION_CAPACITY_EXCEEDED']);
    expect(full.response.status).toBe(201);
    expect(full.response.body.isOverCapacity).toBe(true);
    const both = await h.acknowledging((extra) =>
      post(s.owner, `${P}/sessions/${classA}/participants`, {
        requestId: crypto.randomUUID(),
        applicationId: one.id,
        ...extra,
      }),
    );
    expect(both.warnings).toEqual(['APPLICANT_SCHEDULE_OVERLAP']);
    expect(both.response.status).toBe(201);

    // An acknowledgement of other facts is not enough.
    const third = await h.student(s);
    await post(s.owner, `${P}/sessions/${classB}/participants`, {
      requestId: crypto.randomUUID(),
      applicationId: third.id,
      acknowledgement: {
        warnings: ['SESSION_CAPACITY_EXCEEDED'],
        fingerprint: 'a'.repeat(64),
      },
    })
      .expect(409)
      .expect(code('TRAINING_WARNINGS_CHANGED'));
    expect(
      await h.prisma.tenantAuditLog.count({
        where: { action: 'TRAINING_WARNINGS_ACKNOWLEDGED' },
      }),
    ).toBeGreaterThanOrEqual(4);
  });

  it('books without a permit or medical after a review, moves and cancels bookings', async () => {
    const s = await h.school();
    const kamal = await h.instructor(s);
    const car = await h.vehicle(s);
    const today = await h.accepted(s, kamal, car);
    const tomorrow = await h.accepted(s, kamal, car, {
      from: at('09:00', 1),
      to: at('10:00', 1),
    });
    const student = await h.student(s, { medical: false, permit: false });
    const requestId = crypto.randomUUID();
    const booked = await h.acknowledging((extra) =>
      post(
        s.owner,
        `/tenant/licence-applications/${student.id}/vehicle-classes/${student.classId('B')}/practical-training/schedule`,
        { requestId, sessionId: today, ...extra },
      ),
    );
    expect(booked.warnings).toEqual(['DRIVING_READINESS_REVIEW']);
    expect(booked.response.status).toBe(201);
    expect(booked.response.body).toMatchObject({
      overall: { status: 'IN_PROGRESS', completed: 0, total: 2 },
      classes: expect.arrayContaining([
        expect.objectContaining({
          applicationVehicleClassId: student.classId('B'),
          summaryCode: 'SCHEDULED',
          drivingReadiness: expect.objectContaining({ clear: false }),
        }),
        expect.objectContaining({
          applicationVehicleClassId: student.classId('A'),
          summaryCode: 'NOT_SCHEDULED',
          progressStatus: 'PENDING',
        }),
      ]),
    });
    // The retry (acknowledged or not) returns the same booking.
    await post(s.owner, `${P}/sessions/${today}/participants`, {
      requestId,
      applicationId: student.id,
    }).expect(201);
    expect(await h.prisma.practicalTrainingParticipant.count()).toBe(1);

    const detail = (await get(s.owner, `${P}/sessions/${today}`)).body;
    const first = h.bookingOf(detail, student.id);
    // A nested id of another session is not found.
    await post(
      s.owner,
      `${P}/sessions/${tomorrow}/participants/${first}/cancel`,
      {
        reason: 'x',
      },
    ).expect(404);
    const moved = await h.acknowledging((extra) =>
      post(s.owner, `${P}/sessions/${today}/participants/${first}/reschedule`, {
        targetSessionId: tomorrow,
        reason: 'Family event',
        ...extra,
      }),
    );
    expect(moved.response.status).toBe(201);
    const second = h.bookingOf(moved.response.body, student.id);
    expect(moved.response.body.participants).toEqual([
      expect.objectContaining({ rescheduledFromParticipantId: first }),
    ]);
    await post(
      s.owner,
      `${P}/sessions/${tomorrow}/participants/${second}/cancel`,
      {
        reason: 'Changed their mind',
      },
    ).expect(200);
    const b = (await h.overview(s.owner, student.id)).classes.find(
      (c: { vehicleClass: { code: string } }) => c.vehicleClass.code === 'B',
    );
    expect(b).toMatchObject({
      progressStatus: 'PENDING',
      summaryCode: 'NOT_SCHEDULED',
      currentCycleTotals: { cancelled: 2, bookings: 0 },
    });
    const history = await get(
      s.owner,
      `/tenant/licence-applications/${student.id}/practical-training/history`,
    ).expect(200);
    expect(history.body.total).toBe(2);
  });

  it('offers eligible vehicles and instructors, and only bookable sessions', async () => {
    const s = await h.school();
    const kamal = await h.instructor(s);
    const desk = await h.staff(s, 'FRONT_DESK');
    const car = await h.vehicle(s);
    const spare = await h.vehicle(s);
    const session = await h.accepted(s, kamal, car);
    const student = await h.student(s);
    const query = `vehicleClassCode=B&startAt=${encodeURIComponent(at('09:30').toISOString())}&endAt=${encodeURIComponent(at('10:30').toISOString())}`;
    const vehicles = await get(
      desk.token,
      `${P}/eligible-vehicles?${query}`,
    ).set('X-Branch-Id', s.branchId);
    expect(vehicles.status).toBe(200);
    expect(vehicles.body.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: car,
          eligible: false,
          blocker: 'VEHICLE_RESERVED_FOR_TRAINING',
        }),
        expect.objectContaining({ id: spare, eligible: true, blocker: null }),
      ]),
    );
    const people = await get(
      desk.token,
      `${P}/eligible-instructors?${query}`,
    ).set('X-Branch-Id', s.branchId);
    expect(people.body.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          instructorProfileId: kamal.profileId,
          eligible: true,
          warnings: [
            expect.objectContaining({ code: 'INSTRUCTOR_SCHEDULE_OVERLAP' }),
          ],
        }),
      ]),
    );
    const available = await get(
      desk.token,
      `/tenant/licence-applications/${student.id}/vehicle-classes/${student.classId('B')}/practical-training/available-sessions`,
    ).expect(200);
    expect(available.body.items.map((i: { id: string }) => i.id)).toEqual([
      session,
    ]);
    const eligible = await get(
      kamal.token,
      `${P}/sessions/${session}/eligible-applications`,
    ).expect(200);
    expect(eligible.body.total).toBe(1);
    expect(Object.keys(eligible.body.items[0]).sort()).toEqual([
      'applicant',
      'applicationNumber',
      'applicationType',
      'id',
      'status',
    ]);
  });

  it('keeps schools, branches and roles apart', async () => {
    const s = await h.school('DS1');
    const other = await h.school('DS2');
    const kandy = await h.branch(s, 'Kandy');
    const kamal = await h.instructor(s);
    const elsewhere = await h.staff(s, 'BRANCH_MANAGER', {
      branchIds: [kandy],
    });
    const car = await h.vehicle(s);
    const session = await h.accepted(s, kamal, car);
    const student = await h.student(s);
    const kandyStudent = await h.student(s, { branchId: kandy });
    const booking = await h.enrol(kamal.token, session, student.id);
    const url = `${P}/sessions/${session}`;

    for (const token of [other.owner, elsewhere.token]) {
      await get(token, url).expect(404);
      await get(token, `${url}/readiness`).expect(404);
      await patch(token, url, { capacity: 3 }).expect(404);
      await post(token, `${url}/participants/${booking}/cancel`, {
        reason: 'x',
      }).expect(404);
      await get(
        token,
        `/tenant/licence-applications/${student.id}/practical-training`,
      ).expect(404);
    }
    // Another branch's application, vehicle and instructor are refused.
    await post(s.owner, `${url}/participants`, {
      requestId: crypto.randomUUID(),
      applicationId: kandyStudent.id,
    }).expect(404);
    await h
      .create(
        s,
        {
          vehicleClassCode: 'B',
          scheduledStartAt: at('13:00').toISOString(),
          scheduledEndAt: at('14:00').toISOString(),
          instructorProfileId: kamal.profileId,
        },
        kandy,
      )
      .expect((res) => expect([404, 409]).toContain(res.status));
    await h
      .create(other, {
        vehicleClassCode: 'B',
        scheduledStartAt: at('13:00').toISOString(),
        scheduledEndAt: at('14:00').toISOString(),
        vehicleId: car,
      })
      .expect((res) => expect([404, 409]).toContain(res.status));
    // An instructor manages nothing but their own session.
    await patch(kamal.token, url, { capacity: 3 }).expect(403);
    await get(kamal.token, `${P}/sessions`)
      .set('X-Branch-Id', s.branchId)
      .expect(403);
    const accountant = await h.staff(s, 'ACCOUNTANT');
    await get(accountant.token, url).expect(404);
  });

  it('books several at once, all or nothing', async () => {
    const s = await h.school();
    const kamal = await h.instructor(s);
    const session = await h.accepted(s, kamal, await h.vehicle(s));
    const [one, two, wrong] = [
      await h.student(s),
      await h.student(s),
      await h.student(s, { classes: ['A'] }),
    ];
    const bulk = (ids: string[]) =>
      post(s.owner, `${P}/sessions/${session}/participants/bulk`, {
        applicationIds: ids,
      });
    const refused = await bulk([one.id, two.id, wrong.id])
      .expect(409)
      .expect(code('BULK_ENROLMENT_FAILED'));
    expect(refused.body.details.errors).toEqual([
      expect.objectContaining({
        applicationId: wrong.id,
        code: 'SESSION_CLASS_MISMATCH',
      }),
    ]);
    expect(await h.prisma.practicalTrainingParticipant.count()).toBe(0);
    const booked = await bulk([one.id, two.id]).expect(201);
    expect(booked.body.counts.enrolled).toBe(2);
    await patch(s.owner, `${P}/sessions/${session}`, {
      vehicleClassCode: null,
    }).expect(400);
  });

  it('shows people booked only to staff and instructors still on the session', async () => {
    const s = await h.school();
    const kamal = await h.instructor(s);
    const nimal = await h.instructor(s);
    const session = await h.accepted(s, kamal, await h.vehicle(s));
    const student = await h.student(s);
    await h.enrol(s.owner, session, student.id);
    const url = `${P}/sessions/${session}`;
    expect(
      (await get(kamal.token, `${url}/readiness`)).body.items,
    ).toHaveLength(1);
    await post(kamal.token, `${url}/withdraw-acceptance`, {
      revision: 1,
      reason: 'Surgery on Friday',
    }).expect(200);
    expect((await get(kamal.token, url)).body.participants).toEqual([]);
    expect((await get(kamal.token, `${url}/readiness`)).body.items).toEqual([]);

    await put(s.owner, `${url}/instructor`, {
      instructorProfileId: nimal.profileId,
      reason: 'Kamal is away',
    }).expect(200);
    const offered = await get(nimal.token, url).expect(200);
    expect(offered.body.participants).toHaveLength(1);
    expect((await get(nimal.token, `${url}/readiness`)).body.items).toEqual([]);
    expect(JSON.stringify(offered.body)).not.toContain('Surgery');
    expect(JSON.stringify((await get(s.owner, url)).body)).toContain('Surgery');
    const declined = await post(nimal.token, `${url}/decline`, {
      revision: offered.body.revision,
      reason: 'Already teaching',
    }).expect(200);
    expect(declined.body).toMatchObject({
      label: 'INSTRUCTOR_DECLINED',
      participants: [],
    });
    // Nobody can be booked until someone accepts.
    await post(s.owner, `${url}/participants`, {
      requestId: crypto.randomUUID(),
      applicationId: (await h.student(s)).id,
    }).expect(409);
  });

  it('protects reservations from rentals, in both directions', async () => {
    const s = await h.school();
    const kamal = await h.instructor(s);
    const car = await h.vehicle(s);
    await h.accepted(s, kamal, car);
    const rent = (from: string, to: string) =>
      post(s.owner, `/tenant/vehicles/${car}/rentals-out`, {
        renterName: 'Film crew',
        startsAt: at(from).toISOString(),
        endsAt: at(to).toISOString(),
        rateType: 'FLAT',
        rateAmount: '5000',
      });
    const clash = await rent('10:00', '12:00');
    expect(clash.body.code).toBe('VEHICLE_RESERVED_FOR_TRAINING');
    await rent('12:00', '14:00').expect(201);

    // A rented-in vehicle trains only while the rental covers the session.
    const rental = await post(s.owner, '/tenant/vehicle-rentals-in', {
      vehicle: {
        registrationNumber: 'NB-1234',
        vehicleClass: 'B',
        make: 'Toyota',
        model: 'HiAce',
      },
      provider: 'XYZ Transport',
      startsAt: at('12:00').toISOString(),
      endsAt: at('18:00').toISOString(),
      rateType: 'FLAT',
      rateAmount: '8000',
    }).set('X-Branch-Id', s.branchId);
    expect(rental.status).toBe(201);
    const bus = await h.prisma.vehicle.findFirstOrThrow({
      where: { homeBranchId: null },
    });
    const plan = (from: string, to: string) =>
      h.create(s, {
        vehicleClassCode: 'B',
        scheduledStartAt: at(from).toISOString(),
        scheduledEndAt: at(to).toISOString(),
        vehicleId: bus.id,
      });
    await plan('17:00', '19:00').expect(409);
    await plan('13:00', '15:00').expect(201);
    await post(s.owner, `/tenant/vehicle-rentals-in/${rental.body.id}/cancel`, {
      reason: 'No longer needed',
    })
      .expect(409)
      .expect(code('VEHICLE_RESERVED_FOR_TRAINING'));
  });
});
