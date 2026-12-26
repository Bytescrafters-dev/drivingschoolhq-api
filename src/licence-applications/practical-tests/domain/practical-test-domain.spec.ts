import { expectAppError } from '../../../../test/support/fakes.js';
import {
  assertActualTestDate,
  assertAppointmentDate,
  assertPracticalTestTransition,
  assertTrialDayReached,
  normaliseRegistration,
} from './attempt-rules.js';
import {
  applicationTestSummary,
  type AttemptFact,
  type ClassRequirementFact,
  classTestProgress,
  vehicleRequirementUnmet,
  vehicleRestrictionsOf,
} from './practical-test-progress.js';
import {
  assertAcknowledged,
  type PracticalTestWarning,
  warningsFingerprint,
} from './practical-test-warnings.js';

const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const at = (iso: string) => new Date(iso);
const today = d('2027-03-18');
const fails = async (fn: () => void, code: string) =>
  expectAppError(Promise.resolve().then(fn), code);

let n = 0;
const attempt = (
  status: AttemptFact['status'],
  extra: Partial<AttemptFact> = {},
): AttemptFact => {
  n += 1;
  const done = status !== 'SCHEDULED' && status !== 'CANCELLED';
  return {
    id: `a${n}`,
    appointmentNumber: n,
    status,
    result: null,
    scheduledDate: d('2027-03-10'),
    scheduledAt: at('2027-03-01T03:00:00Z'),
    actualTestDate:
      status === 'COMPLETED' || status === 'AWAITING_RESULT'
        ? d('2027-03-10')
        : null,
    outcomeRecordedAt: done ? at('2027-03-10T08:00:00Z') : null,
    resultRecordedAt:
      status === 'COMPLETED' ? at('2027-03-10T08:00:00Z') : null,
    reviewReason: null,
    ...extra,
  };
};
const passed = (extra: Partial<AttemptFact> = {}) =>
  attempt('COMPLETED', { result: 'PASSED', ...extra });
const failed = (extra: Partial<AttemptFact> = {}) =>
  attempt('COMPLETED', { result: 'FAILED', ...extra });

describe('practical test attempt rules', () => {
  it('allows only the defined transitions', async () => {
    expect(() =>
      assertPracticalTestTransition('SCHEDULED', 'recordResult'),
    ).not.toThrow();
    expect(() =>
      assertPracticalTestTransition('AWAITING_RESULT', 'recordResult'),
    ).not.toThrow();
    // A test awaiting its result is never cancelled or rescheduled.
    await fails(
      () => assertPracticalTestTransition('AWAITING_RESULT', 'cancel'),
      'INVALID_PRACTICAL_TEST_TRANSITION',
    );
    await fails(
      () => assertPracticalTestTransition('AWAITING_RESULT', 'reschedule'),
      'INVALID_PRACTICAL_TEST_TRANSITION',
    );
    // Terminal records change only through corrections.
    for (const status of ['COMPLETED', 'ABSENT', 'NOT_CONDUCTED'] as const) {
      await fails(
        () => assertPracticalTestTransition(status, 'recordResult'),
        'INVALID_PRACTICAL_TEST_TRANSITION',
      );
      expect(() =>
        assertPracticalTestTransition(status, 'correct'),
      ).not.toThrow();
    }
    await fails(
      () => assertPracticalTestTransition('CANCELLED', 'correct'),
      'INVALID_PRACTICAL_TEST_TRANSITION',
    );
  });

  it('keeps dates honest', async () => {
    expect(() => assertAppointmentDate(today, today)).not.toThrow();
    await fails(
      () => assertAppointmentDate(d('2027-03-17'), today),
      'PRACTICAL_TEST_DATE_IN_PAST',
    );
    await fails(
      () => assertTrialDayReached(d('2027-03-19'), today),
      'PRACTICAL_TEST_NOT_YET_DUE',
    );
    expect(() => assertTrialDayReached(today, today)).not.toThrow();
    await fails(
      () => assertActualTestDate(d('2027-03-19'), d('2027-03-10'), today),
      'PRACTICAL_TEST_DATE_IN_FUTURE',
    );
    await fails(
      () => assertActualTestDate(d('2027-03-09'), d('2027-03-10'), today),
      'PRACTICAL_TEST_DATE_BEFORE_APPOINTMENT',
    );
    // A late entry: the official date stays in the past.
    expect(() =>
      assertActualTestDate(d('2027-03-11'), d('2027-03-10'), today),
    ).not.toThrow();
  });

  it('normalises registration numbers', () => {
    expect(normaliseRegistration('  cab  5678 ')).toBe('CAB 5678');
  });
});

describe('class practical test progress', () => {
  it('only an effective pass completes the class', () => {
    expect(classTestProgress([], null, today)).toMatchObject({
      progressStatus: 'PENDING',
      summaryCode: 'NOT_SCHEDULED',
      effectivePass: null,
    });
    const f = failed();
    const p = classTestProgress([f], null, today);
    expect(p).toMatchObject({
      progressStatus: 'IN_PROGRESS',
      summaryCode: 'FOLLOW_UP',
    });
    expect(p.lastOutcome?.id).toBe(f.id);
    const pass = passed();
    expect(classTestProgress([failed(), pass], null, today)).toMatchObject({
      progressStatus: 'COMPLETED',
      summaryCode: 'PASSED',
      effectivePass: { id: pass.id },
      counts: { examined: 2, passed: 1, failed: 1 },
    });
  });

  it('a pass under review does not count', () => {
    const pass = passed({ reviewReason: 'VEHICLE_REQUIREMENT_UNMET' });
    expect(classTestProgress([pass], null, today)).toMatchObject({
      progressStatus: 'IN_PROGRESS',
      summaryCode: 'REVIEW_REQUIRED',
      effectivePass: null,
      passUnderReview: { id: pass.id },
    });
  });

  it('absence, cancellation and tests not conducted never complete', () => {
    const p = classTestProgress(
      [attempt('ABSENT'), attempt('NOT_CONDUCTED'), attempt('CANCELLED')],
      null,
      today,
    );
    expect(p).toMatchObject({
      progressStatus: 'IN_PROGRESS',
      summaryCode: 'FOLLOW_UP',
      counts: { absent: 1, notConducted: 1, cancelled: 1, examined: 0 },
    });
    expect(
      classTestProgress([attempt('CANCELLED')], null, today).progressStatus,
    ).toBe('PENDING');
  });

  it('flags an overdue appointment, never marking it absent', () => {
    const overdue = attempt('SCHEDULED', { scheduledDate: d('2027-03-17') });
    expect(classTestProgress([overdue], null, today)).toMatchObject({
      summaryCode: 'OVERDUE',
      unresolved: { id: overdue.id, status: 'SCHEDULED' },
    });
    const todays = attempt('SCHEDULED', { scheduledDate: today });
    expect(classTestProgress([todays], null, today).summaryCode).toBe(
      'SCHEDULED',
    );
    expect(
      classTestProgress([attempt('AWAITING_RESULT')], null, today).summaryCode,
    ).toBe('AWAITING_RESULT');
  });

  it('a pass recorded before the class was withdrawn never counts again', () => {
    const pass = passed();
    const p = classTestProgress([pass], at('2027-03-12T00:00:00Z'), today);
    expect(p.effectivePass).toBeNull();
    expect(p.progressStatus).toBe('PENDING');
    expect(p.summaryCode).toBe('NOT_SCHEDULED');
    const again = passed({ resultRecordedAt: at('2027-03-15T00:00:00Z') });
    expect(
      classTestProgress([pass, again], at('2027-03-12T00:00:00Z'), today)
        .effectivePass?.id,
    ).toBe(again.id);
  });
});

describe('application practical test summary', () => {
  const cls = (
    attempts: AttemptFact[],
    extra: Partial<ClassRequirementFact> = {},
  ): ClassRequirementFact => ({
    classStatus: 'ACTIVE',
    applicability: 'REQUIRED',
    progress: classTestProgress(attempts, null, today),
    ...extra,
  });

  it('A passed, B failed, B1 passed: 2/3, prerequisite not met', () => {
    const s = applicationTestSummary([
      cls([passed()], { classStatus: 'COMPLETED' }),
      cls([failed()]),
      cls([passed()], { classStatus: 'COMPLETED' }),
    ]);
    expect(s).toMatchObject({
      status: 'IN_PROGRESS',
      requiredClasses: 3,
      passedClasses: 2,
      prerequisiteMet: false,
    });
  });

  it('a successful retest completes it (3/3)', () => {
    expect(
      applicationTestSummary([
        cls([passed()]),
        cls([failed(), passed()]),
        cls([passed()]),
      ]),
    ).toMatchObject({
      status: 'COMPLETED',
      passedClasses: 3,
      prerequisiteMet: true,
    });
  });

  it('withdrawing the failed class leaves 2/2 (its history stays out)', () => {
    expect(
      applicationTestSummary([
        cls([passed()]),
        cls([failed()], { classStatus: 'WITHDRAWN' }),
        cls([passed()]),
      ]),
    ).toMatchObject({
      status: 'COMPLETED',
      requiredClasses: 2,
      prerequisiteMet: true,
    });
  });

  it('a newly added class keeps it incomplete', () => {
    expect(
      applicationTestSummary([cls([passed()]), cls([passed()]), cls([])]),
    ).toMatchObject({
      status: 'IN_PROGRESS',
      passedClasses: 2,
      prerequisiteMet: false,
    });
  });

  it('no classes never counts as done', () => {
    expect(applicationTestSummary([])).toMatchObject({
      status: 'PENDING',
      prerequisiteMet: false,
    });
    expect(
      applicationTestSummary([cls([passed()], { classStatus: 'WITHDRAWN' })]),
    ).toMatchObject({ prerequisiteMet: false });
  });

  it('a genuinely exempt configuration is not required', () => {
    expect(
      applicationTestSummary([cls([], { applicability: 'EXEMPT' })]),
    ).toMatchObject({ status: 'NOT_REQUIRED', prerequisiteMet: true });
  });

  it('an unconfirmed requirement or a pass under review blocks it', () => {
    expect(
      applicationTestSummary([
        cls([passed()]),
        cls([], { applicability: 'CONDITIONAL' }),
      ]),
    ).toMatchObject({ unresolvedClasses: 1, prerequisiteMet: false });
    expect(
      applicationTestSummary([
        cls([passed({ reviewReason: 'READINESS_NOT_MET' })]),
      ]),
    ).toMatchObject({ reviewBlockedClasses: 1, prerequisiteMet: false });
  });
});

describe('trial vehicle requirement', () => {
  it('only the applicant-owned restriction needs the applicant’s vehicle', () => {
    expect(
      vehicleRequirementUnmet(['APPLICANT_OWNED_VEHICLE_REQUIRED'], 'EXTERNAL'),
    ).toBe(true);
    expect(
      vehicleRequirementUnmet(['APPLICANT_OWNED_VEHICLE_REQUIRED'], null),
    ).toBe(true);
    expect(
      vehicleRequirementUnmet(
        ['APPLICANT_OWNED_VEHICLE_REQUIRED'],
        'CUSTOMER_OWNED',
      ),
    ).toBe(false);
    // Other restrictions are shown, never enforced.
    expect(
      vehicleRequirementUnmet(['ADAPTED_VEHICLE_REQUIRED'], 'SCHOOL_MANAGED'),
    ).toBe(false);
    expect(
      vehicleRestrictionsOf([
        'CORRECTIVE_LENSES_REQUIRED',
        'AUTOMATIC_TRANSMISSION_ONLY',
      ]),
    ).toEqual(['AUTOMATIC_TRANSMISSION_ONLY']);
  });
});

describe('practical test warning acknowledgement', () => {
  const warnings: PracticalTestWarning[] = [
    {
      code: 'PRACTICAL_TRAINING_INCOMPLETE',
      applicationVehicleClassId: 'c1',
      vehicleClassCode: 'B',
      message: 'm',
    },
  ];

  it('needs the current fingerprint', async () => {
    await fails(
      () =>
        assertAcknowledged('SCHEDULE', ['c1'], '2027-03-18', warnings, null),
      'PRACTICAL_TEST_ACKNOWLEDGEMENT_REQUIRED',
    );
    const fingerprint = warningsFingerprint(
      'SCHEDULE',
      ['c1'],
      '2027-03-18',
      warnings,
    );
    expect(() =>
      assertAcknowledged('SCHEDULE', ['c1'], '2027-03-18', warnings, {
        warnings: ['PRACTICAL_TRAINING_INCOMPLETE'],
        fingerprint,
      }),
    ).not.toThrow();
    // Another date is another fact set.
    await fails(
      () =>
        assertAcknowledged('SCHEDULE', ['c1'], '2027-03-19', warnings, {
          warnings: ['PRACTICAL_TRAINING_INCOMPLETE'],
          fingerprint,
        }),
      'PRACTICAL_TEST_WARNINGS_CHANGED',
    );
    expect(() =>
      assertAcknowledged('SCHEDULE', ['c1'], '2027-03-18', [], null),
    ).not.toThrow();
  });
});
