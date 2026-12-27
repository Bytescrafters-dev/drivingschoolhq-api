import { describe, expect, it } from 'vitest';
import { expectAppError } from '../../../../test/support/fakes.js';
import { parseIsoDate } from '../../../common/time/calendar-date.js';
import {
  assertCoverage,
  assertIssuanceDates,
  coverageMismatch,
  finalizationPosition,
  type FinalizationFacts,
  type IssuanceClassFact,
  issuanceBlockers,
} from './issuance-rules.js';

const d = parseIsoDate;
const rejects = (fn: () => unknown, code: string) =>
  expectAppError(Promise.resolve().then(fn), code);

function cls(
  id: string,
  over: Partial<IssuanceClassFact> = {},
): IssuanceClassFact {
  return {
    applicationVehicleClassId: id,
    vehicleClassCode: id.toUpperCase(),
    classStatus: 'COMPLETED',
    testApplicability: 'REQUIRED',
    effectivePass: { attemptId: `${id}-pass`, actualTestDate: d('2027-03-15') },
    passUnderReview: false,
    ...over,
  } as IssuanceClassFact;
}

describe('issuanceBlockers', () => {
  it('needs an effective pass for every current required class', () => {
    expect(issuanceBlockers([cls('a'), cls('b')])).toEqual([]);
    expect(
      issuanceBlockers([
        cls('a'),
        cls('b', { effectivePass: null, classStatus: 'ACTIVE' }),
      ]),
    ).toEqual([
      {
        code: 'PRACTICAL_TEST_NOT_PASSED',
        applicationVehicleClassId: 'b',
        vehicleClassCode: 'B',
      },
    ]);
  });

  it('ignores withdrawn classes (A/B issued while B1 was withdrawn)', () => {
    expect(
      issuanceBlockers([
        cls('a'),
        cls('b'),
        cls('b1', { classStatus: 'WITHDRAWN', effectivePass: null }),
      ]),
    ).toEqual([]);
  });

  it('never counts a pass under review or an unresolved requirement', () => {
    expect(
      issuanceBlockers([
        cls('a', { effectivePass: null, passUnderReview: true }),
        cls('b', { testApplicability: 'CONDITIONAL', effectivePass: null }),
      ]).map((b) => b.code),
    ).toEqual([
      'PRACTICAL_TEST_REVIEW_REQUIRED',
      'PRACTICAL_TEST_REQUIREMENT_UNRESOLVED',
    ]);
  });

  it('does not require a pass for an optional or exempt test', () => {
    expect(
      issuanceBlockers([
        cls('a', { testApplicability: 'OPTIONAL', effectivePass: null }),
        cls('b', { testApplicability: 'EXEMPT', effectivePass: null }),
      ]),
    ).toEqual([]);
  });

  it('blocks an application with no class left', () => {
    expect(issuanceBlockers([cls('a', { classStatus: 'WITHDRAWN' })])).toEqual([
      { code: 'NO_CURRENT_CLASSES' },
    ]);
  });
});

describe('coverage', () => {
  const classes = [cls('a'), cls('b'), cls('b1', { classStatus: 'WITHDRAWN' })];

  it('accepts exactly the current classes', () => {
    expect(coverageMismatch(['b', 'a'], classes)).toBeNull();
    expect(() => assertCoverage(['a', 'b'], classes)).not.toThrow();
  });

  it('reports missing and withdrawn classes', async () => {
    expect(coverageMismatch(['a', 'b1'], classes)).toEqual({
      missing: ['b'],
      unexpected: ['b1'],
    });
    await rejects(
      () => assertCoverage(['a'], classes),
      'ISSUANCE_CLASS_COVERAGE_MISMATCH',
    );
    await rejects(
      () => assertCoverage(['a', 'a', 'b'], classes),
      'VALIDATION_FAILED',
    );
  });
});

describe('assertIssuanceDates', () => {
  const today = d('2027-03-20');
  const passed = [
    { vehicleClassCode: 'A', passDate: d('2027-03-10'), endorsedDate: null },
    { vehicleClassCode: 'B', passDate: d('2027-03-15'), endorsedDate: null },
  ];

  it('accepts an endorsement on or after the last pass, up to today', () => {
    expect(() =>
      assertIssuanceDates(d('2027-03-15'), null, passed, today),
    ).not.toThrow();
    expect(() =>
      assertIssuanceDates(d('2027-03-20'), d('2027-09-20'), passed, today),
    ).not.toThrow();
  });

  it('refuses future, pre-pass and non-increasing expiry dates', async () => {
    await rejects(
      () => assertIssuanceDates(d('2027-03-21'), null, passed, today),
      'LICENCE_ISSUANCE_DATE_IN_FUTURE',
    );
    await rejects(
      () => assertIssuanceDates(d('2027-03-14'), null, passed, today),
      'LICENCE_ISSUANCE_BEFORE_PRACTICAL_TEST',
    );
    await rejects(
      () =>
        assertIssuanceDates(d('2027-03-15'), d('2027-03-15'), passed, today),
      'LICENCE_ISSUANCE_EXPIRY_INVALID',
    );
  });

  it('keeps a class endorsement date between its pass and the issue date', async () => {
    const early = [
      {
        vehicleClassCode: 'A',
        passDate: d('2027-03-10'),
        endorsedDate: d('2027-03-11'),
      },
    ];
    expect(() =>
      assertIssuanceDates(d('2027-03-15'), null, early, today),
    ).not.toThrow();
    await rejects(
      () =>
        assertIssuanceDates(
          d('2027-03-15'),
          null,
          [{ ...early[0], endorsedDate: d('2027-03-09') }],
          today,
        ),
      'LICENCE_ISSUANCE_ENDORSEMENT_DATE_INVALID',
    );
    await rejects(
      () =>
        assertIssuanceDates(
          d('2027-03-15'),
          null,
          [{ ...early[0], endorsedDate: d('2027-03-16') }],
          today,
        ),
      'LICENCE_ISSUANCE_ENDORSEMENT_DATE_INVALID',
    );
  });
});

describe('finalizationPosition', () => {
  const base: FinalizationFacts = {
    status: 'ACTIVE',
    issuanceBlockers: [],
    issuance: { coverageMatches: true },
    openAppointments: 0,
    settlementBlockers: [],
  };
  const position = (over: Partial<FinalizationFacts>) =>
    finalizationPosition({ ...base, ...over });

  it('is ready to complete when endorsed, settled and nothing is open', () => {
    expect(position({})).toEqual({ label: 'READY_TO_COMPLETE', blockers: [] });
  });

  it('keeps endorsement and settlement distinct (endorsed while money is owed)', () => {
    expect(
      position({ settlementBlockers: ['APPLICATION_OUTSTANDING_BALANCE'] }),
    ).toEqual({
      label: 'ENDORSED_AWAITING_SETTLEMENT',
      blockers: ['APPLICATION_OUTSTANDING_BALANCE'],
    });
    expect(position({ openAppointments: 1 }).blockers).toEqual([
      'APPLICATION_OPERATIONAL_ACTIVITY_UNRESOLVED',
    ]);
  });

  it('is ready to record once tests are done, whatever is owed', () => {
    expect(
      position({
        issuance: null,
        settlementBlockers: ['APPLICATION_OUTSTANDING_BALANCE'],
      }),
    ).toEqual({
      label: 'READY_TO_RECORD',
      blockers: [
        'OFFICIAL_ENDORSEMENT_NOT_CONFIRMED',
        'APPLICATION_OUTSTANDING_BALANCE',
      ],
    });
  });

  it('is not ready while tests are incomplete, coverage differs or the case is held', () => {
    expect(
      position({
        issuance: null,
        issuanceBlockers: [{ code: 'PRACTICAL_TEST_NOT_PASSED' }],
      }).label,
    ).toBe('NOT_READY');
    expect(position({ issuance: { coverageMatches: false } })).toEqual({
      label: 'NOT_READY',
      blockers: ['ISSUANCE_CLASS_COVERAGE_MISMATCH'],
    });
    expect(position({ status: 'ON_HOLD', issuance: null }).label).toBe(
      'NOT_READY',
    );
  });

  it('reports terminal outcomes without blockers', () => {
    expect(position({ status: 'COMPLETED' })).toEqual({
      label: 'COMPLETED',
      blockers: [],
    });
    expect(position({ status: 'ABANDONED', issuance: null }).label).toBe(
      'ABANDONED',
    );
  });
});
