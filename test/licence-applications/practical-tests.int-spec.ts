import {
  practicalHarness,
  type Student,
} from '../support/practical-harness.js';

/**
 * Chunk 15 against the real database: concurrency on one class and the
 * constraints / triggers that back the attempt invariants.
 */
describe('Practical tests (real database)', () => {
  const h = practicalHarness();
  const T = '/tenant/practical-tests';
  const external = { source: 'EXTERNAL', registrationNumber: 'CAB 1234' };

  async function setup() {
    const s = await h.school();
    const st = await h.student(s, { classes: ['B'], permit: false });
    await h.permit(s, st.id, [st.classId('B')], {
      issuedDate: '2026-11-02',
      expiryDate: '2028-05-01',
    });
    await h.prisma.licenceApplication.update({
      where: { id: st.id },
      data: { status: 'ACTIVE', activatedAt: new Date() },
    });
    return { s, st };
  }

  /** Schedules class B for the day (acknowledging the warnings). */
  function scheduleRequest(
    token: string,
    st: Student,
    date: string,
    acknowledgement?: object,
  ) {
    return h.post(
      token,
      `/tenant/licence-applications/${st.id}/practical-tests/schedule`,
      {
        requestId: crypto.randomUUID(),
        classes: [
          { applicationVehicleClassId: st.classId('B'), scheduledDate: date },
        ],
        ...(acknowledgement ? { acknowledgement } : {}),
      },
    );
  }

  async function acknowledgementFor(token: string, st: Student, date: string) {
    const first = await scheduleRequest(token, st, date);
    expect(first.body.code).toBe('PRACTICAL_TEST_ACKNOWLEDGEMENT_REQUIRED');
    const d = first.body.details;
    return {
      warnings: [...new Set(d.warnings.map((w: { code: string }) => w.code))],
      fingerprint: d.fingerprint,
    };
  }

  async function scheduled() {
    const { s, st } = await setup();
    const ack = await acknowledgementFor(s.owner, st, '2027-03-08');
    await scheduleRequest(s.owner, st, '2027-03-08', ack).expect(201);
    const attempt = await h.prisma.practicalTestAttempt.findFirstOrThrow();
    return { s, st, attempt };
  }

  it('keeps one open appointment per class under concurrent scheduling', async () => {
    const { s, st } = await setup();
    const ack = await acknowledgementFor(s.owner, st, '2027-03-10');
    const results = await Promise.all(
      Array.from({ length: 4 }, () =>
        scheduleRequest(s.owner, st, '2027-03-10', ack),
      ),
    );
    const statuses = results.map((r) => r.status).sort();
    expect(statuses.filter((x) => x === 201)).toHaveLength(1);
    for (const r of results.filter((x) => x.status !== 201)) {
      expect(r.status).toBe(409);
    }
    expect(await h.prisma.practicalTestAttempt.count()).toBe(1);
  });

  it('accepts one of two simultaneous results and one re-examination fee', async () => {
    const { s, st, attempt } = await scheduled();
    const send = (result: string) =>
      h.post(s.owner, `${T}/${attempt.id}/result`, {
        result,
        expectedVersion: attempt.version,
        actualTestDate: '2027-03-08',
        confirmExaminationConducted: true,
        vehicle: external,
      });
    const [one, two] = await Promise.all([send('FAILED'), send('PASSED')]);
    expect([one.status, two.status].sort()).toEqual([200, 409]);
    const row = await h.prisma.practicalTestAttempt.findUniqueOrThrow({
      where: { id: attempt.id },
    });
    expect(row.status).toBe('COMPLETED');

    if (row.result === 'FAILED') {
      const { financialSequence } = (
        await h
          .get(
            s.owner,
            `/tenant/licence-applications/${st.id}/financial-summary`,
          )
          .expect(200)
      ).body;
      const fees = await Promise.all(
        [1, 2].map(() =>
          h.post(s.owner, `${T}/${attempt.id}/re-examination-fee`, {
            amount: '2500',
            expectedFinancialSequence: financialSequence,
          }),
        ),
      );
      expect(fees.filter((f) => f.status === 200)).toHaveLength(1);
      expect(
        await h.prisma.applicationPackagePriceRevision.count({
          where: { practicalTestAttemptId: attempt.id },
        }),
      ).toBe(1);
    }
  });

  it('guards attempts and their history in the database', async () => {
    const { s, attempt } = await scheduled();
    const id = attempt.id;
    const raw = (sql: string) => h.prisma.$executeRawUnsafe(sql, id);

    // No deletes; the date and class are fixed (reschedule makes a new attempt).
    await expect(
      raw('DELETE FROM practical_test_attempts WHERE id = $1::uuid'),
    ).rejects.toThrow();
    await expect(
      raw(
        `UPDATE practical_test_attempts SET "scheduledDate" = '2027-04-01' WHERE id = $1::uuid`,
      ),
    ).rejects.toThrow();
    // COMPLETED needs a result, a test date and a confirmed vehicle.
    await expect(
      raw(
        `UPDATE practical_test_attempts SET status = 'COMPLETED' WHERE id = $1::uuid`,
      ),
    ).rejects.toThrow();
    // A review only on a completed attempt.
    await expect(
      raw(
        `UPDATE practical_test_attempts SET "reviewReason" = 'OTHER', "reviewRaisedAt" = now() WHERE id = $1::uuid`,
      ),
    ).rejects.toThrow();
    // Events are append-only.
    await expect(
      raw(
        'DELETE FROM practical_test_attempt_events WHERE "attemptId" = $1::uuid',
      ),
    ).rejects.toThrow();

    // Cancelled is final.
    await h
      .post(s.owner, `${T}/${id}/cancel`, { reason: 'Customer abroad' })
      .expect(200);
    await expect(
      raw(
        `UPDATE practical_test_attempts SET status = 'SCHEDULED', "cancelledAt" = NULL, "cancelledByTenantUserId" = NULL, "cancellationReason" = NULL WHERE id = $1::uuid`,
      ),
    ).rejects.toThrow();
  });
});
