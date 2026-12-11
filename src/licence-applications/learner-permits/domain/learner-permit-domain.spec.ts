import { parseIsoDate, toIsoDate } from '../../../common/time/calendar-date.js';
import {
  type EligibilityFacts,
  evaluateRule,
  type PermitEntitlementFact,
  type RuleToEvaluate,
} from '../../eligibility/domain/evaluators.js';
import {
  classCoverage,
  type CoverageClass,
  type EntitlementRecord,
  permitProgress,
  type PermitRecord,
} from './permit-coverage.js';
import { entitlementValues, assertPermitDates } from './permit-rules.js';
import { practicalTiming } from './permit-timing.js';
import { validityOn } from './permit-validity.js';

const d = parseIsoDate;
const iso = (date: Date | null) => (date ? toIsoDate(date) : null);
const sameDay = (instant: Date) => d(instant.toISOString().slice(0, 10));

const permitDates = (over: Partial<Parameters<typeof validityOn>[0]> = {}) => ({
  issuedDate: d('2026-12-10'),
  expiryDate: d('2028-06-10'),
  status: 'RECORDED' as const,
  statusEffectiveDate: null,
  statusRecordedOn: null,
  ...over,
});

const entitlementDates = (
  over: Partial<Parameters<typeof validityOn>[1]> = {},
) => ({
  entitlementIssuedDate: d('2026-12-10'),
  entitlementExpiryDate: null,
  status: 'RECORDED' as const,
  statusEffectiveDate: null,
  statusRecordedOn: null,
  ...over,
});

describe('learner permit validity', () => {
  it('is valid from the later issue date through the earlier expiry (inclusive)', () => {
    const permit = permitDates();
    const later = entitlementDates({
      entitlementIssuedDate: d('2026-12-20'),
      entitlementExpiryDate: d('2027-12-31'),
    });
    expect(validityOn(permit, later, d('2026-12-19')).validity).toBe(
      'NOT_YET_VALID',
    );
    expect(validityOn(permit, later, d('2026-12-20')).validity).toBe('VALID');
    expect(validityOn(permit, later, d('2027-12-31')).validity).toBe('VALID');
    const after = validityOn(permit, later, d('2028-01-01'));
    expect(after.validity).toBe('EXPIRED');
    expect(iso(after.effectiveUntil)).toBe('2027-12-31');
    // The document expiry bounds the class too.
    expect(
      validityOn(permit, entitlementDates(), d('2028-06-10')).validity,
    ).toBe('VALID');
    expect(
      validityOn(permit, entitlementDates(), d('2028-06-11')).validity,
    ).toBe('EXPIRED');
  });

  it('invalidates from the official effective date, or from recording when unknown', () => {
    const revoked = permitDates({
      status: 'REVOKED',
      statusEffectiveDate: d('2027-03-01'),
      statusRecordedOn: d('2027-03-05'),
    });
    expect(
      validityOn(revoked, entitlementDates(), d('2027-02-28')).validity,
    ).toBe('VALID');
    expect(
      validityOn(revoked, entitlementDates(), d('2027-03-01')),
    ).toMatchObject({ validity: 'INVALIDATED', reasons: ['PERMIT_REVOKED'] });

    const unknownDate = entitlementDates({
      status: 'CANCELLED',
      statusRecordedOn: d('2027-03-05'),
    });
    expect(
      validityOn(permitDates(), unknownDate, d('2027-03-05')).validity,
    ).toBe('INVALIDATED');
    expect(
      validityOn(permitDates(), unknownDate, d('2027-01-10')),
    ).toMatchObject({
      validity: 'UNKNOWN',
      reasons: ['INVALIDATION_DATE_UNKNOWN'],
    });
    // Before the document existed it is simply not yet valid.
    expect(
      validityOn(permitDates(), unknownDate, d('2026-12-01')).validity,
    ).toBe('NOT_YET_VALID');
  });

  it('never treats superseded or voided records as usable', () => {
    expect(
      validityOn(
        permitDates(),
        entitlementDates({ status: 'SUPERSEDED' }),
        d('2027-01-01'),
      ).validity,
    ).toBe('INVALIDATED');
    expect(
      validityOn(
        permitDates({ status: 'VOIDED' }),
        entitlementDates(),
        d('2027-01-01'),
      ),
    ).toMatchObject({ validity: 'INVALIDATED', reasons: ['ENTERED_IN_ERROR'] });
  });
});

describe('learner permit date rules', () => {
  const permit = { issuedDate: d('2026-12-10'), expiryDate: d('2028-06-10') };

  it('rejects unissued documents and impossible ranges', () => {
    expect(() =>
      assertPermitDates(d('2026-12-12'), d('2028-06-10'), d('2026-12-11')),
    ).toThrow(
      expect.objectContaining({ code: 'LEARNER_PERMIT_ISSUE_DATE_IN_FUTURE' }),
    );
    expect(() =>
      assertPermitDates(d('2026-12-10'), d('2026-12-10'), d('2026-12-11')),
    ).toThrow(
      expect.objectContaining({ code: 'LEARNER_PERMIT_INVALID_DATE_RANGE' }),
    );
    // Historical, already expired permits are fine.
    expect(() =>
      assertPermitDates(d('2023-01-01'), d('2024-07-01'), d('2026-12-11')),
    ).not.toThrow();
  });

  it('defaults to a new learner period from the class issue date', () => {
    const v = entitlementValues(
      {
        applicationVehicleClassId: 'c',
        entitlementIssuedDate: d('2026-12-20'),
      },
      permit,
    );
    expect(v.continuity).toBe('NEW_PERIOD');
    expect(iso(v.recognisedLearnerSinceDate)).toBe('2026-12-20');
  });

  it('accepts a confirmed earlier learner period, never an assumed one', () => {
    const continued = entitlementValues(
      {
        applicationVehicleClassId: 'c',
        entitlementIssuedDate: d('2027-02-15'),
        continuity: 'CONTINUED',
        recognisedLearnerSinceDate: d('2026-12-10'),
        continuityReference: 'DMT letter 12',
      },
      { issuedDate: d('2027-02-15'), expiryDate: d('2028-06-10') },
    );
    expect(iso(continued.recognisedLearnerSinceDate)).toBe('2026-12-10');
    const unconfirmed = entitlementValues(
      {
        applicationVehicleClassId: 'c',
        entitlementIssuedDate: d('2027-02-15'),
        continuity: 'UNCONFIRMED',
      },
      { issuedDate: d('2027-02-15'), expiryDate: d('2028-06-10') },
    );
    expect(unconfirmed.recognisedLearnerSinceDate).toBeNull();
    expect(() =>
      entitlementValues(
        {
          applicationVehicleClassId: 'c',
          entitlementIssuedDate: d('2027-02-15'),
          continuity: 'CONTINUED',
          recognisedLearnerSinceDate: d('2026-12-10'),
        },
        permit,
      ),
    ).toThrow(
      expect.objectContaining({ code: 'LEARNER_PERMIT_INVALID_CONTINUITY' }),
    );
    expect(() =>
      entitlementValues(
        {
          applicationVehicleClassId: 'c',
          entitlementIssuedDate: d('2026-12-10'),
          continuity: 'CONTINUED',
          recognisedLearnerSinceDate: d('2026-12-20'),
          continuityReference: 'x',
        },
        permit,
      ),
    ).toThrow(
      expect.objectContaining({ code: 'LEARNER_PERMIT_INVALID_CONTINUITY' }),
    );
  });

  it('keeps class dates inside the document', () => {
    for (const bad of [
      { entitlementIssuedDate: d('2028-07-01') },
      {
        entitlementIssuedDate: d('2026-12-10'),
        entitlementExpiryDate: d('2028-07-01'),
      },
      {
        entitlementIssuedDate: d('2026-12-10'),
        entitlementExpiryDate: d('2026-12-01'),
      },
    ]) {
      expect(() =>
        entitlementValues({ applicationVehicleClassId: 'c', ...bad }, permit),
      ).toThrow(
        expect.objectContaining({ code: 'LEARNER_PERMIT_INVALID_DATE_RANGE' }),
      );
    }
  });
});

describe('practical test timing', () => {
  it('takes the later of the waiting period and the minimum age', () => {
    const timing = practicalTiming(
      [
        {
          ruleType: 'MINIMUM_PERMIT_HOLDING_PERIOD',
          outcome: 'NOT_MET',
          earliestDate: d('2027-03-10'),
        },
        {
          ruleType: 'MINIMUM_AGE',
          outcome: 'MET',
          earliestDate: d('2027-02-15'),
        },
      ],
      d('2028-06-10'),
    );
    expect(iso(timing.earliestPracticalTestDate)).toBe('2027-03-10');
    expect(timing.timingRequirementsMet).toBe(false);
    expect(timing.conditions).toEqual(['MINIMUM_LEARNER_PERIOD_NOT_MET']);
  });

  it('is unknown when a component is unknown or not configured (never zero)', () => {
    const unknown = practicalTiming(
      [
        {
          ruleType: 'MINIMUM_PERMIT_HOLDING_PERIOD',
          outcome: 'UNKNOWN',
          earliestDate: null,
        },
        {
          ruleType: 'MINIMUM_AGE',
          outcome: 'MET',
          earliestDate: d('2027-02-15'),
        },
      ],
      null,
    );
    expect(unknown.earliestPracticalTestDate).toBeNull();
    expect(unknown.timingRequirementsMet).toBeNull();
    expect(iso(unknown.minimumAgeReachedOn)).toBe('2027-02-15');
    const missing = practicalTiming(
      [
        {
          ruleType: 'MINIMUM_AGE',
          outcome: 'MET',
          earliestDate: d('2027-02-15'),
        },
      ],
      null,
    );
    expect(missing.waitingPeriod).toBe('NOT_CONFIGURED');
    expect(missing.timingRequirementsMet).toBeNull();
    expect(missing.conditions).toContain('WAITING_PERIOD_RULE_NOT_CONFIGURED');
  });

  it('flags when no date in the validity window satisfies the timing', () => {
    const timing = practicalTiming(
      [
        {
          ruleType: 'MINIMUM_PERMIT_HOLDING_PERIOD',
          outcome: 'NOT_MET',
          earliestDate: d('2027-03-10'),
        },
        {
          ruleType: 'MINIMUM_AGE',
          outcome: 'NOT_MET',
          earliestDate: d('2027-09-01'),
        },
      ],
      d('2027-06-30'),
    );
    expect(timing.conditions).toContain(
      'NO_QUALIFYING_DATE_IN_VALIDITY_WINDOW',
    );
  });
});

describe('permit coverage and stage progress', () => {
  const cls = (
    id: string,
    code: string,
    over: Partial<CoverageClass> = {},
  ) => ({
    applicationVehicleClassId: id,
    vehicleClassId: `vc-${code}`,
    code,
    status: 'ACTIVE' as const,
    lastWithdrawnAt: null,
    ...over,
  });
  const permit: PermitRecord = {
    id: 'p1',
    applicationId: 'app',
    permitNumber: null,
    issuedDate: d('2026-12-10'),
    expiryDate: d('2028-06-10'),
    issuingOffice: null,
    issuanceType: 'INITIAL',
    previousPermitId: null,
    status: 'RECORDED',
    statusEffectiveDate: null,
    statusReason: null,
    statusReference: null,
    statusRecordedAt: null,
    prerequisiteReconciliationReason: null,
    fileId: null,
    notes: null,
    version: 1,
    clientRequestId: null,
    recordedAt: new Date('2026-12-10T06:00:00Z'),
  };
  const ent = (
    id: string,
    classId: string,
    over: Partial<EntitlementRecord> = {},
  ): EntitlementRecord => ({
    id,
    permitId: 'p1',
    applicationVehicleClassId: classId,
    entitlementIssuedDate: d('2026-12-10'),
    entitlementExpiryDate: null,
    continuity: 'NEW_PERIOD',
    recognisedLearnerSinceDate: d('2026-12-10'),
    continuityReference: null,
    previousEntitlementId: null,
    isCurrent: true,
    status: 'RECORDED',
    statusEffectiveDate: null,
    statusRecordedAt: null,
    officialRestrictions: null,
    notes: null,
    confirmedAt: new Date('2026-12-10T06:00:00Z'),
    version: 1,
    recordedAt: new Date('2026-12-10T06:00:00Z'),
    ...over,
  });

  it('counts per class: partial coverage is in progress, all covered completes', () => {
    const classes = [cls('a', 'A'), cls('b', 'B'), cls('b1', 'B1')];
    const partial = permitProgress(
      classCoverage(
        classes,
        [permit],
        [ent('e1', 'a'), ent('e2', 'b')],
        d('2027-01-01'),
        sameDay,
      ),
    );
    expect(partial).toMatchObject({
      progressStatus: 'IN_PROGRESS',
      coveredClassCount: 2,
      requiredClassCount: 3,
      missingClassCodes: ['B1'],
    });
    const none = permitProgress(
      classCoverage(classes, [], [], d('2027-01-01'), sameDay),
    );
    expect(none.progressStatus).toBe('PENDING');
  });

  it('keeps expired coverage completed but flags it; withdrawn classes do not count', () => {
    const rows = classCoverage(
      [cls('a', 'A'), cls('w', 'C', { status: 'WITHDRAWN' })],
      [permit],
      [ent('e1', 'a')],
      d('2028-07-01'),
      sameDay,
    );
    expect(permitProgress(rows)).toMatchObject({
      progressStatus: 'COMPLETED',
      requiredClassCount: 1,
      attention: [{ code: 'EXPIRED', classCode: 'A' }],
    });
  });

  it('needs reconfirmation after a class is withdrawn and added back', () => {
    const rows = classCoverage(
      [cls('a', 'A', { lastWithdrawnAt: new Date('2026-12-15T06:00:00Z') })],
      [permit],
      [ent('e1', 'a')],
      d('2027-01-01'),
      sameDay,
    );
    expect(rows[0]!.coverage).toBe('REVIEW_REQUIRED');
    expect(permitProgress(rows).progressStatus).toBe('PENDING');
    const reconfirmed = classCoverage(
      [cls('a', 'A', { lastWithdrawnAt: new Date('2026-12-15T06:00:00Z') })],
      [permit],
      [ent('e1', 'a', { confirmedAt: new Date('2026-12-16T06:00:00Z') })],
      d('2027-01-01'),
      sameDay,
    );
    expect(reconfirmed[0]!.coverage).toBe('COVERED');
  });

  it('drops coverage for officially cancelled or revoked entitlements', () => {
    const rows = classCoverage(
      [cls('a', 'A')],
      [permit],
      [
        ent('e1', 'a', {
          status: 'REVOKED',
          statusRecordedAt: new Date('2027-02-01T06:00:00Z'),
        }),
      ],
      d('2027-03-01'),
      sameDay,
    );
    expect(rows[0]).toMatchObject({
      coverage: 'INVALIDATED',
      validity: { validity: 'INVALIDATED' },
    });
    expect(permitProgress(rows).attention).toContainEqual({
      code: 'INVALIDATED',
      classCode: 'A',
    });
  });
});

describe('permit eligibility rules', () => {
  const A = { id: 'vc-a', code: 'A' };
  const B = { id: 'vc-b', code: 'B' };
  const B1 = { id: 'vc-b1', code: 'B1' };
  const fact = (
    since: string | null,
    from = '2026-12-10',
  ): PermitEntitlementFact => ({
    recognisedSince: since ? d(since) : null,
    effectiveFrom: d(from),
    effectiveUntil: d('2028-06-10'),
    permitIssuedDate: d('2026-12-10'),
    permitExpiryDate: d('2028-06-10'),
  });
  const facts = (over: Partial<EligibilityFacts> = {}): EligibilityFacts => ({
    today: d('2026-12-21'),
    dateOfBirth: d('2008-02-15'),
    heightCm: null,
    existingLicence: null,
    requestedClasses: [A, B, B1],
    dmtApplicationDate: null,
    medicalCertificates: new Map(),
    permitEntitlements: new Map([
      [A.id, fact('2026-12-10')],
      [B.id, fact('2026-12-10')],
      [B1.id, fact('2026-12-20', '2026-12-20')],
    ]),
    ...over,
  });
  const holding: RuleToEvaluate = {
    id: 'hold',
    ruleType: 'MINIMUM_PERMIT_HOLDING_PERIOD',
    parameters: { months: 3 },
    evaluationPoint: 'PRACTICAL_TEST',
    vehicleClasses: [],
  };
  const one = (rule: RuleToEvaluate, f: EligibilityFacts) =>
    evaluateRule(rule, f)[0]!;

  it('times each class from its own recognised learner period', () => {
    const only = (c: { id: string; code: string }, at: string) =>
      one(
        holding,
        facts({ requestedClasses: [c], eventDates: { PRACTICAL_TEST: d(at) } }),
      );
    expect(only(A, '2027-03-10')).toMatchObject({ outcome: 'MET' });
    expect(iso(only(A, '2027-03-10').earliestDate)).toBe('2027-03-10');
    expect(only(B1, '2027-03-10').outcome).toBe('NOT_MET');
    expect(iso(only(B1, '2027-03-10').earliestDate)).toBe('2027-03-20');
  });

  it('previews without a test date and stays unchanged before any permit', () => {
    const preview = one(holding, facts());
    expect(preview.outcome).toBe('NOT_YET_APPLICABLE');
    expect(iso(preview.earliestDate)).toBe('2027-03-20');
    const before = one(holding, facts({ permitEntitlements: new Map() }));
    const legacy = one(holding, facts({ permitEntitlements: undefined }));
    expect(before.fingerprint).toBe(legacy.fingerprint);
    expect(before.outcome).toBe('NOT_YET_APPLICABLE');
  });

  it('is unknown with an unconfirmed learner period', () => {
    expect(
      one(
        holding,
        facts({
          requestedClasses: [A],
          permitEntitlements: new Map([[A.id, fact(null)]]),
          eventDates: { PRACTICAL_TEST: d('2027-06-01') },
        }),
      ).outcome,
    ).toBe('UNKNOWN');
  });

  it('clamps calendar months at month ends', () => {
    const result = one(
      holding,
      facts({
        requestedClasses: [A],
        permitEntitlements: new Map([[A.id, fact('2026-11-30')]]),
        eventDates: { PRACTICAL_TEST: d('2027-02-28') },
      }),
    );
    expect(iso(result.earliestDate)).toBe('2027-02-28');
    expect(result.outcome).toBe('MET');
  });

  it('reviews a recorded validity longer than the configured maximum', () => {
    const validity: RuleToEvaluate = {
      id: 'max',
      ruleType: 'MAXIMUM_PERMIT_VALIDITY',
      parameters: { months: 18 },
      evaluationPoint: 'LEARNER_PERMIT',
      vehicleClasses: [],
    };
    expect(one(validity, facts({ requestedClasses: [A] })).outcome).toBe('MET');
    const long = { ...fact('2026-12-10'), permitExpiryDate: d('2028-06-11') };
    expect(
      one(
        validity,
        facts({
          requestedClasses: [A],
          permitEntitlements: new Map([[A.id, long]]),
        }),
      ).outcome,
    ).toBe('NOT_MET');
  });
});
