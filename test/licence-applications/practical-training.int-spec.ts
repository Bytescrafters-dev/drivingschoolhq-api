import { at, practicalHarness } from '../support/practical-harness.js';

/** Concurrency and database guards, through the real app and database. */
describe('Practical training (real database)', () => {
  const h = practicalHarness();
  const { P, post, put, get } = h;

  const statuses = (results: { status: number }[]) =>
    results.map((r) => r.status).sort();

  async function running() {
    const s = await h.school();
    const kamal = await h.instructor(s);
    const car = await h.vehicle(s);
    const session = await h.accepted(s, kamal, car);
    const student = await h.student(s);
    const booking = await h.enrol(s.owner, session, student.id);
    h.clock.current = at('09:00');
    await post(kamal.token, `${P}/sessions/${session}/start`, {
      odometerKm: 50_000,
    }).expect(200);
    return { s, kamal, car, session, student, booking };
  }

  it('reserves a vehicle once under simultaneous planning, across branches', async () => {
    const s = await h.school();
    const car = await h.vehicle(s);
    const plan = () =>
      h.create(s, {
        vehicleClassCode: 'B',
        scheduledStartAt: at('09:00').toISOString(),
        scheduledEndAt: at('10:00').toISOString(),
        vehicleId: car,
      });
    const results = await Promise.all([plan(), plan(), plan(), plan()]);
    expect(statuses(results)).toEqual([201, 409, 409, 409]);
  });

  it('starts one session and one turn, whatever arrives together', async () => {
    const { kamal, session, booking, s } = await running();
    const turn = () =>
      post(
        kamal.token,
        `${P}/sessions/${session}/participants/${booking}/turns`,
        { requestId: crypto.randomUUID(), markAttended: true },
      );
    const results = await Promise.all([turn(), turn(), turn()]);
    expect(statuses(results)).toEqual([201, 409, 409]);
    expect(await h.prisma.practicalTrainingActivity.count()).toBe(1);

    // Cancelling the application at the same time as ending the turn never
    // leaves an open turn or a cancelled booking with driving.
    const open = await h.prisma.practicalTrainingActivity.findFirstOrThrow();
    const student = open.applicationId;
    const [ended, closed] = await Promise.all([
      post(
        kamal.token,
        `${P}/sessions/${session}/participants/${booking}/turns/${open.id}/end`,
      ),
      h.cancelApplication(s, student),
    ]);
    expect(ended.status).toBe(200);
    // Closed after the end, or refused because they were still driving.
    expect([200, 409]).toContain(closed.status);
    if (closed.status === 409) {
      expect(closed.body.code).toBe('APPLICANT_DRIVING_IN_PROGRESS');
      expect((await h.cancelApplication(s, student)).status).toBe(200);
    }
    const participant =
      await h.prisma.practicalTrainingParticipant.findFirstOrThrow();
    expect(participant.attendanceStatus).toBe('ATTENDED');
    expect(
      await h.prisma.practicalTrainingActivity.count({
        where: { endedAt: null },
      }),
    ).toBe(0);
  });

  it('accepts only the details the instructor saw when they change together', async () => {
    const s = await h.school();
    const kamal = await h.instructor(s);
    const [one, two] = [await h.vehicle(s), await h.vehicle(s)];
    const id = (
      await h
        .create(s, {
          vehicleClassCode: 'B',
          scheduledStartAt: at('09:00').toISOString(),
          scheduledEndAt: at('10:00').toISOString(),
          vehicleId: one,
          instructorProfileId: kamal.profileId,
        })
        .expect(201)
    ).body.id as string;
    await Promise.all([
      post(kamal.token, `${P}/sessions/${id}/accept`, { revision: 1 }),
      put(s.owner, `${P}/sessions/${id}/vehicle`, {
        vehicleId: two,
        reason: 'Service due',
      }),
    ]);
    const { body } = await get(s.owner, `${P}/sessions/${id}`).expect(200);
    expect(body).toMatchObject({
      vehicle: { id: two },
      label: 'AWAITING_ACCEPTANCE',
      assignment: { status: 'PENDING_ACCEPTANCE', revision: body.revision },
    });
  });

  it('books one application once under simultaneous requests', async () => {
    const s = await h.school();
    const kamal = await h.instructor(s);
    const session = await h.accepted(s, kamal, await h.vehicle(s));
    const student = await h.student(s);
    const requestId = crypto.randomUUID();
    const book = (id: string) =>
      post(s.owner, `${P}/sessions/${session}/participants`, {
        requestId: id,
        applicationId: student.id,
      });
    const results = await Promise.all([
      book(requestId),
      book(requestId),
      book(crypto.randomUUID()),
    ]);
    expect(results.filter((r) => r.status >= 500)).toEqual([]);
    expect(
      await h.prisma.practicalTrainingParticipant.count({
        where: { attendanceStatus: { not: 'CANCELLED' } },
      }),
    ).toBe(1);
  });

  it('protects history in the database itself', async () => {
    const { kamal, session, booking, s } = await running();
    const { prisma } = h;
    const turns = `${P}/sessions/${session}/participants/${booking}/turns`;
    const { body } = await post(kamal.token, turns, {
      requestId: crypto.randomUUID(),
      markAttended: true,
    }).expect(201);
    const turnId = body.participants[0].activeTurn.id as string;
    const turn = await prisma.practicalTrainingActivity.findUniqueOrThrow({
      where: { id: turnId },
    });
    const refused = (work: Promise<unknown>) => expect(work).rejects.toThrow();

    const { id: _id, ...copy } = turn;
    await refused(
      prisma.practicalTrainingActivity.create({
        data: { ...copy, clientRequestId: crypto.randomUUID() },
      }),
    );
    h.clock.current = at('09:20');
    await post(kamal.token, `${turns}/${turnId}/end`).expect(200);
    const other = await h.vehicle(s);
    await refused(
      prisma.practicalTrainingActivity.update({
        where: { id: turnId },
        data: { vehicleId: other },
      }),
    );
    await refused(
      prisma.practicalTrainingActivity.update({
        where: { id: turnId },
        data: { durationSeconds: 5 },
      }),
    );
    await refused(
      prisma.practicalTrainingActivity.delete({ where: { id: turnId } }),
    );
    await refused(
      prisma.practicalTrainingParticipant.update({
        where: { id: booking },
        data: {
          attendanceStatus: 'ABSENT',
          attendedAt: null,
          attendanceSource: null,
        },
      }),
    );
    await refused(
      prisma.practicalTrainingParticipant.update({
        where: { id: booking },
        data: { cycle: 2 },
      }),
    );
    await refused(prisma.practicalTrainingParticipantEvent.deleteMany());
    await refused(
      prisma.practicalTrainingSession.update({
        where: { id: session },
        data: { vehicleId: other },
      }),
    );
    await refused(prisma.practicalInstructorAssignment.deleteMany());
    await refused(
      prisma.practicalTrainingSession.update({
        where: { id: session },
        data: { status: 'CANCELLED' },
      }),
    );
  });

  it('never lets a withdrawn class drive when both arrive together', async () => {
    const { kamal, session, booking, s, student } = await running();
    const base = `/tenant/licence-applications/${student.id}`;
    const { financialSequence } = (
      await get(s.owner, `${base}/financial-summary`).expect(200)
    ).body;
    const [turn, amended] = await Promise.all([
      post(
        kamal.token,
        `${P}/sessions/${session}/participants/${booking}/turns`,
        { requestId: crypto.randomUUID(), markAttended: true },
      ),
      post(s.owner, `${base}/class-amendments`, {
        expectedFinancialSequence: financialSequence,
        reason: 'Customer asked',
        price: { unchanged: true },
        withdraw: ['B'],
      }),
    ]);
    // Exactly one of them went through.
    expect([turn.status < 300, amended.status < 300].sort()).toEqual([
      false,
      true,
    ]);
    expect(await h.prisma.practicalTrainingActivity.count()).toBe(
      turn.status < 300 ? 1 : 0,
    );
  });
});
