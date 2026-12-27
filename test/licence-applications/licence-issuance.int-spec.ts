import { practicalHarness } from '../support/practical-harness.js';

/**
 * Chunk 16 against the real database: concurrent recording, completion
 * racing abandonment or a payment, and the constraints / triggers backing
 * the issuance evidence and the closure snapshot.
 */
describe('Licence issuance (real database)', () => {
  const h = practicalHarness();
  const T = '/tenant/practical-tests';
  const app = (id: string) => `/tenant/licence-applications/${id}`;
  const TODAY = '2027-03-08';

  /** An ACTIVE single-class (B) application whose practical test is passed. */
  async function passed() {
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
    const schedule = (acknowledgement?: object) =>
      h.post(s.owner, `${app(st.id)}/practical-tests/schedule`, {
        requestId: crypto.randomUUID(),
        classes: [
          { applicationVehicleClassId: st.classId('B'), scheduledDate: TODAY },
        ],
        ...(acknowledgement ? { acknowledgement } : {}),
      });
    const first = await schedule();
    if (first.status !== 201) {
      const d = first.body.details;
      await schedule({
        warnings: [...new Set(d.warnings.map((w: { code: string }) => w.code))],
        fingerprint: d.fingerprint,
      }).expect(201);
    }
    const attempt = await h.prisma.practicalTestAttempt.findFirstOrThrow({
      where: { applicationId: st.id },
    });
    await h
      .post(s.owner, `${T}/${attempt.id}/result`, {
        result: 'PASSED',
        expectedVersion: attempt.version,
        actualTestDate: TODAY,
        confirmExaminationConducted: true,
        vehicle: { source: 'EXTERNAL', registrationNumber: 'CAB 1234' },
      })
      .expect(200);
    const evidence = (extra: object = {}) => ({
      confirmedEndorsedLearnerPermit: true,
      issuedDate: TODAY,
      classes: [{ applicationVehicleClassId: st.classId('B') }],
      ...extra,
    });
    return { s, st, evidence };
  }

  const sequence = async (token: string, id: string) =>
    (await h.get(token, `${app(id)}/financial-summary`).expect(200)).body
      .financialSequence as number;

  it('keeps one recorded issuance under concurrent recording', async () => {
    const { s, st, evidence } = await passed();
    const results = await Promise.all([
      h.post(s.owner, `${app(st.id)}/licence-issuance`, evidence()),
      h.post(
        s.owner,
        `${app(st.id)}/licence-issuance`,
        evidence({ officialReference: 'WP/1' }),
      ),
      h.post(
        s.owner,
        `${app(st.id)}/licence-issuance`,
        evidence({ expiryDate: '2027-09-08' }),
      ),
    ]);
    const ok = results.filter((r) => r.status === 201);
    expect(ok.length).toBeGreaterThanOrEqual(1);
    for (const r of results.filter((x) => x.status !== 201)) {
      expect(r.status).toBe(409);
      expect(r.body.code).toBe('ISSUANCE_ALREADY_CONFIRMED_REVIEW_REQUIRED');
    }
    expect(
      await h.prisma.licenceIssuance.count({
        where: { applicationId: st.id, status: 'RECORDED' },
      }),
    ).toBe(1);
  });

  it('leaves exactly one outcome when completion races abandonment', async () => {
    const { s, st, evidence } = await passed();
    await h
      .post(s.owner, `${app(st.id)}/payments`, {
        requestId: crypto.randomUUID(),
        amount: '25000',
        method: 'CASH',
      })
      .expect(201);
    const [complete, abandon] = await Promise.all([
      h.post(s.owner, `${app(st.id)}/complete`, { evidence: evidence() }),
      h.post(s.owner, `${app(st.id)}/abandon`, { reason: 'No contact' }),
    ]);
    const row = await h.prisma.licenceApplication.findUniqueOrThrow({
      where: { id: st.id },
    });
    expect(await h.prisma.applicationFinancialClosure.count()).toBe(1);
    if (row.status === 'COMPLETED') {
      expect(complete.status).toBe(200);
      expect(abandon.status).toBe(409);
    } else {
      expect(row.status).toBe('ABANDONED');
      expect(abandon.status).toBe(200);
      expect(complete.status).toBe(409);
      // Abandoned first: no evidence was recorded.
      expect(await h.prisma.licenceIssuance.count()).toBe(0);
    }
  });

  it('refuses a completion based on a balance that a payment changed meanwhile', async () => {
    const { s, st, evidence } = await passed();
    await h
      .post(s.owner, `${app(st.id)}/licence-issuance`, evidence())
      .expect(201);
    const seq = await sequence(s.owner, st.id);
    const [complete, payment] = await Promise.all([
      h.post(s.owner, `${app(st.id)}/complete`, {
        expectedFinancialSequence: seq,
        financialDisposition: 'WAIVE_OUTSTANDING',
        financialReason: 'Goodwill',
      }),
      h.post(s.owner, `${app(st.id)}/payments`, {
        requestId: crypto.randomUUID(),
        amount: '5000',
        method: 'CASH',
      }),
    ]);
    const row = await h.prisma.licenceApplication.findUniqueOrThrow({
      where: { id: st.id },
    });
    if (row.status === 'COMPLETED') {
      // Closed first (25,000 waived): the payment can't exceed what is due.
      expect(complete.status).toBe(200);
      expect(payment.status).toBe(409);
    } else {
      // Paid first: the reviewed balance is stale, nothing is waived.
      expect(payment.status).toBe(201);
      expect(complete.status).toBe(409);
      expect(complete.body.code).toBe('APPLICATION_FINANCIAL_CLOSURE_STALE');
      expect(
        await h.prisma.applicationLedgerEntry.count({
          where: { applicationId: st.id, type: 'WAIVER' },
        }),
      ).toBe(0);
    }
  });

  it('guards the evidence and the closure link in the database', async () => {
    const { s, st, evidence } = await passed();
    await h
      .post(s.owner, `${app(st.id)}/licence-issuance`, evidence())
      .expect(201);
    const issuance = await h.prisma.licenceIssuance.findFirstOrThrow();
    const raw = (sql: string, ...args: unknown[]) =>
      h.prisma.$executeRawUnsafe(sql, ...args);

    // No deletes; ownership and confirmation are immutable; one RECORDED.
    await expect(
      raw('DELETE FROM licence_issuances WHERE id = $1::uuid', issuance.id),
    ).rejects.toThrow();
    await expect(
      raw(
        `UPDATE licence_issuances SET "confirmedAt" = now() - interval '1 day' WHERE id = $1::uuid`,
        issuance.id,
      ),
    ).rejects.toThrow();
    await expect(
      raw(
        `UPDATE licence_issuances SET "expiryDate" = "issuedDate" WHERE id = $1::uuid`,
        issuance.id,
      ),
    ).rejects.toThrow();
    await expect(
      raw(
        `DELETE FROM licence_issuance_classes WHERE "issuanceId" = $1::uuid`,
        issuance.id,
      ),
    ).rejects.toThrow();
    await expect(
      raw(
        `UPDATE licence_issuance_events SET notes = 'x' WHERE "issuanceId" = $1::uuid`,
        issuance.id,
      ),
    ).rejects.toThrow();
    // VOIDED needs its fields and is final.
    await expect(
      raw(
        `UPDATE licence_issuances SET status = 'VOIDED' WHERE id = $1::uuid`,
        issuance.id,
      ),
    ).rejects.toThrow();

    // A COMPLETED closure must name its issuance (and only COMPLETED may).
    await h
      .post(s.owner, `${app(st.id)}/payments`, {
        requestId: crypto.randomUUID(),
        amount: '25000',
        method: 'CASH',
      })
      .expect(201);
    await h.post(s.owner, `${app(st.id)}/complete`, {}).expect(200);
    const closure =
      await h.prisma.applicationFinancialClosure.findFirstOrThrow();
    expect(closure.licenceIssuanceId).toBe(issuance.id);
    // The CHECK on its own (another application, so no unique clash).
    const other = await h.student(s, { classes: ['B'] });
    const base = {
      tenantId: closure.tenantId,
      applicationId: other.id,
      sequence: 1,
      netCollected: '0',
      waivedBefore: '0',
      outstandingBefore: '0',
      creditBefore: '0',
      outstandingAfter: '0',
      creditAfter: '0',
      disposition: 'NONE' as const,
      closedByTenantUserId: closure.closedByTenantUserId,
    };
    await expect(
      h.prisma.applicationFinancialClosure.create({
        data: { ...base, terminalStatus: 'COMPLETED' },
      }),
    ).rejects.toThrow(/issuance_chk/);
    await expect(
      h.prisma.applicationFinancialClosure.create({
        data: {
          ...base,
          terminalStatus: 'CANCELLED',
          licenceIssuanceId: issuance.id,
        },
      }),
    ).rejects.toThrow();
    await h.prisma.applicationFinancialClosure.create({
      data: { ...base, terminalStatus: 'CANCELLED' },
    });
  });
});
