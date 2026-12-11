import { expectAppError } from '../../../../test/support/fakes.js';
import {
  assertAbsenceAllowed,
  assertFutureAppointment,
  assertPastEvent,
  assertScore,
  assertWrittenTestTransition,
  businessTimeNow,
} from './attempt-rules.js';
import {
  evaluateReadiness,
  requiredAcknowledgements,
  type ReadinessInput,
} from './readiness.js';
import {
  type AttemptFact,
  queueOf,
  writtenTestProgress,
} from './written-test-progress.js';

const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const today = d('2027-02-10');
const fails = async (fn: () => void, code: string) =>
  expectAppError(Promise.resolve().then(fn), code);

let n = 0;
const attempt = (
  status: AttemptFact['status'],
  scheduled: string,
  extra: Partial<AttemptFact> = {},
): AttemptFact => {
  n += 1;
  return {
    id: `a${n}`,
    appointmentNumber: n,
    status,
    result: null,
    scheduledDate: d(scheduled),
    scheduledTime: null,
    actualExamDate:
      status === 'COMPLETED' || status === 'AWAITING_RESULT'
        ? d(scheduled)
        : null,
    ...extra,
  };
};

describe('written test attempt rules', () => {
  it('allows only the defined transitions', async () => {
    expect(() =>
      assertWrittenTestTransition('SCHEDULED', 'recordResult'),
    ).not.toThrow();
    expect(() =>
      assertWrittenTestTransition('AWAITING_RESULT', 'recordResult'),
    ).not.toThrow();
    await fails(
      () => assertWrittenTestTransition('AWAITING_RESULT', 'cancel'),
      'INVALID_WRITTEN_TEST_TRANSITION',
    );
    await fails(
      () => assertWrittenTestTransition('COMPLETED', 'recordAttendance'),
      'INVALID_WRITTEN_TEST_TRANSITION',
    );
    await fails(
      () => assertWrittenTestTransition('CANCELLED', 'correctResult'),
      'INVALID_WRITTEN_TEST_TRANSITION',
    );
  });

  it('guards appointment, event and absence timing in Colombo time', async () => {
    expect(businessTimeNow(new Date('2027-02-10T04:00:00Z'))).toBe('09:30');
    expect(() =>
      assertFutureAppointment(today, null, today, '15:00'),
    ).not.toThrow();
    expect(() =>
      assertFutureAppointment(today, '16:00', today, '15:00'),
    ).not.toThrow();
    await fails(
      () => assertFutureAppointment(today, '09:00', today, '15:00'),
      'EXAM_APPOINTMENT_IN_PAST',
    );
    await fails(
      () => assertFutureAppointment(d('2027-02-09'), null, today, '08:00'),
      'EXAM_APPOINTMENT_IN_PAST',
    );
    await fails(
      () => assertPastEvent(d('2027-02-11'), today),
      'EXAM_EVENT_IN_FUTURE',
    );
    expect(() =>
      assertAbsenceAllowed(today, null, today, '08:00'),
    ).not.toThrow();
    await fails(
      () => assertAbsenceAllowed(today, '10:00', today, '09:59'),
      'EXAM_NOT_YET_HELD',
    );
    await fails(
      () => assertAbsenceAllowed(d('2027-02-11'), null, today, '23:00'),
      'EXAM_NOT_YET_HELD',
    );
  });

  it('checks scores without deciding the result', async () => {
    expect(() => assertScore(null, null)).not.toThrow();
    expect(() => assertScore(30, 40)).not.toThrow();
    await fails(() => assertScore(41, 40), 'WRITTEN_TEST_SCORE_INVALID');
    await fails(() => assertScore(-1, null), 'WRITTEN_TEST_SCORE_INVALID');
    await fails(() => assertScore(null, 0), 'WRITTEN_TEST_SCORE_INVALID');
  });
});

describe('written test progress and queues', () => {
  it('is pending with nothing or only cancellations', () => {
    const p = writtenTestProgress(
      [attempt('CANCELLED', '2027-02-01')],
      today,
      '10:00',
    );
    expect(p).toMatchObject({
      progressStatus: 'PENDING',
      summaryCode: 'NOT_SCHEDULED',
      counts: { cancelled: 1, attended: 0 },
    });
    expect(queueOf('REQUIRED', p)).toBe('NOT_SCHEDULED');
  });

  it('follows an appointment through overdue attendance, failure and a pass', () => {
    const upcoming = writtenTestProgress(
      [attempt('SCHEDULED', '2027-02-20')],
      today,
      '10:00',
    );
    expect(queueOf('REQUIRED', upcoming)).toBe('UPCOMING');
    expect(upcoming.progressStatus).toBe('IN_PROGRESS');
    const overdue = writtenTestProgress(
      [attempt('SCHEDULED', '2027-02-05')],
      today,
      '10:00',
    );
    expect(overdue.summaryCode).toBe('ATTENDANCE_OVERDUE');
    expect(queueOf('REQUIRED', overdue)).toBe('AWAITING');
    const todayOnly = writtenTestProgress(
      [attempt('SCHEDULED', '2027-02-10')],
      today,
      '10:00',
    );
    expect(todayOnly.summaryCode).toBe('SCHEDULED');

    const failed = attempt('COMPLETED', '2027-01-10', { result: 'FAILED' });
    const absent = attempt('ABSENT', '2027-01-20');
    const follow = writtenTestProgress([failed, absent], today, '10:00');
    expect(follow).toMatchObject({
      summaryCode: 'FOLLOW_UP',
      lastOutcome: { id: absent.id },
      counts: { attended: 1, failed: 1, absent: 1 },
    });
    expect(queueOf('REQUIRED', follow)).toBe('FOLLOW_UP');

    const rebooked = writtenTestProgress(
      [failed, absent, attempt('SCHEDULED', '2027-03-01')],
      today,
      '10:00',
    );
    expect(queueOf('REQUIRED', rebooked)).toBe('UPCOMING');

    const passed = attempt('COMPLETED', '2027-02-01', { result: 'PASSED' });
    const done = writtenTestProgress([failed, absent, passed], today, '10:00');
    expect(done).toMatchObject({
      progressStatus: 'COMPLETED',
      effectivePass: { id: passed.id },
      counts: { passed: 1, appointments: 3 },
    });
    expect(queueOf('REQUIRED', done)).toBe('PASSED');
    expect(queueOf('CONDITIONAL', done)).toBe('NEEDS_CONFIRMATION');
  });
});

describe('written test readiness', () => {
  const base: ReadinessInput = {
    applicationStatus: 'ACTIVE',
    applicability: 'REQUIRED',
    hasUnresolved: false,
    hasPass: false,
    theory: {
      applicability: 'OPTIONAL',
      progressStatus: 'COMPLETED',
      summaryCode: 'COMPLETED',
    },
    guidelines: [],
    medical: { summaryCode: 'COMPLETED', progressStatus: 'COMPLETED' },
    missingDocuments: [],
    outstanding: null,
  };

  it('lists blockers without ever saying eligible', () => {
    expect(evaluateReadiness(base)).toMatchObject({
      blockers: [],
      warnings: [],
    });
    expect(
      evaluateReadiness({
        ...base,
        applicationStatus: 'ON_HOLD',
        applicability: 'CONDITIONAL',
        hasUnresolved: true,
      }).blockers.map((b) => b.code),
    ).toEqual([
      'APPLICATION_NOT_ACTIVE_FOR_EXAM',
      'WRITTEN_TEST_REQUIREMENT_UNRESOLVED',
      'UNRESOLVED_WRITTEN_TEST_EXISTS',
    ]);
    expect(
      evaluateReadiness({ ...base, applicability: 'EXEMPT' }).blockers[0]!.code,
    ).toBe('WRITTEN_TEST_NOT_APPLICABLE');
  });

  it('needs acknowledgement for incomplete theory and unmet guidelines only', () => {
    const r = evaluateReadiness({
      ...base,
      theory: {
        applicability: 'OPTIONAL',
        progressStatus: 'IN_PROGRESS',
        summaryCode: 'SCHEDULED',
      },
      guidelines: [
        {
          ruleId: 'r1',
          code: 'AGE_WRITTEN_TEST',
          title: 'Minimum age 17',
          scopeKey: 'application',
          outcome: 'NOT_MET',
          referenceDate: '2027-02-20',
          earliestDate: '2027-05-01',
        },
        {
          ruleId: 'r2',
          code: 'X',
          title: 'Info',
          scopeKey: 'application',
          outcome: 'MET',
          referenceDate: null,
          earliestDate: null,
        },
      ],
      medical: {
        summaryCode: 'ACTION_REQUIRED',
        progressStatus: 'IN_PROGRESS',
      },
      missingDocuments: ['Birth certificate'],
      outstanding: '10000.00',
    });
    expect(requiredAcknowledgements(r)).toEqual([
      'THEORY_TRAINING_INCOMPLETE',
      'REGULATORY_GUIDELINE:AGE_WRITTEN_TEST',
    ]);
    expect(r.warnings.map((w) => w.code)).toEqual([
      'THEORY_TRAINING_INCOMPLETE',
      'REGULATORY_GUIDELINE',
      'MEDICAL_NOT_CLEARED',
      'DOCUMENTS_NOT_COLLECTED',
      'OUTSTANDING_BALANCE',
    ]);
    // Exempt theory: no warning. Balance changes keep the fingerprint.
    const exempt = evaluateReadiness({
      ...base,
      theory: {
        applicability: 'EXEMPT',
        progressStatus: 'PENDING',
        summaryCode: 'NOT_REQUIRED',
      },
    });
    expect(exempt.warnings).toEqual([]);
    expect(
      evaluateReadiness({ ...base, outstanding: '1.00' }).fingerprint,
    ).toBe(evaluateReadiness(base).fingerprint);
  });
});
