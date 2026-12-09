import { parseIsoDate, toIsoDate } from '../../../common/time/calendar-date.js';
import {
  type EligibilityFacts,
  evaluateRule,
  type RuleToEvaluate,
} from './evaluators.js';

const d = parseIsoDate;
const B = { id: 'class-b', code: 'B' };
const C1 = { id: 'class-c1', code: 'C1' };
const C = { id: 'class-c', code: 'C' };

const facts = (over: Partial<EligibilityFacts> = {}): EligibilityFacts => ({
  today: d('2026-12-08'),
  dateOfBirth: d('2009-03-15'),
  heightCm: 150,
  existingLicence: null,
  requestedClasses: [B],
  dmtApplicationDate: null,
  medicalCertificates: new Map(),
  ...over,
});

const rule = (over: Partial<RuleToEvaluate>): RuleToEvaluate => ({
  id: 'rule-1',
  ruleType: 'INFORMATIONAL',
  parameters: {},
  evaluationPoint: 'REGISTRATION',
  vehicleClasses: [],
  ...over,
});

const one = (r: RuleToEvaluate, f: EligibilityFacts) => {
  const [result, ...rest] = evaluateRule(r, f);
  expect(rest).toEqual([]);
  return result!;
};

describe('eligibility evaluators', () => {
  it('leaves informational rules unevaluated', () => {
    expect(one(rule({}), facts()).outcome).toBe('NOT_EVALUATED');
  });

  describe('minimum age', () => {
    const age = (years: number, point: RuleToEvaluate['evaluationPoint']) =>
      rule({
        ruleType: 'MINIMUM_AGE',
        parameters: { years },
        evaluationPoint: point,
      });

    it('checks registration-time age against today', () => {
      expect(one(age(17, 'REGISTRATION'), facts())).toMatchObject({
        outcome: 'MET',
        observed: { ageYears: 17 },
      });
      expect(one(age(18, 'REGISTRATION'), facts())).toMatchObject({
        outcome: 'NOT_MET',
      });
    });

    it('previews future events instead of failing them', () => {
      const result = one(age(18, 'PRACTICAL_TEST'), facts());
      expect(result.outcome).toBe('NOT_YET_APPLICABLE');
      expect(toIsoDate(result.earliestDate!)).toBe('2027-03-15');
    });

    it('uses the actual DMT date, unknown until recorded', () => {
      expect(one(age(17, 'DMT_APPLICATION'), facts()).outcome).toBe('UNKNOWN');
      expect(
        one(
          age(17, 'DMT_APPLICATION'),
          facts({ dmtApplicationDate: d('2026-03-14') }),
        ).outcome,
      ).toBe('NOT_MET');
    });
  });

  describe('minimum height (class-scoped)', () => {
    const height = rule({
      ruleType: 'MINIMUM_HEIGHT',
      parameters: { centimetres: 152.4 },
      vehicleClasses: [C, { id: 'class-d', code: 'D' }],
    });

    it('evaluates once per requested class in scope, never covering others', () => {
      const results = evaluateRule(
        height,
        facts({ requestedClasses: [C1, C], heightCm: 150 }),
      );
      expect(results).toHaveLength(1);
      expect(results[0]).toMatchObject({
        scopeKey: 'class:class-c',
        vehicleClass: C,
        outcome: 'NOT_MET',
      });
      expect(evaluateRule(height, facts({ requestedClasses: [C1] }))).toEqual(
        [],
      );
    });

    it('is unknown without a recorded height', () => {
      expect(
        one(height, facts({ requestedClasses: [C], heightCm: null })).outcome,
      ).toBe('UNKNOWN');
    });
  });

  describe('existing licence and classes', () => {
    const licence = rule({ ruleType: 'EXISTING_LICENCE_REQUIRED' });
    const classRule = rule({
      ruleType: 'EXISTING_VEHICLE_CLASS_REQUIRED',
      parameters: { anyOfClassCodes: ['B', 'B1'] },
    });

    it('never assumes a licence is absent', () => {
      expect(one(licence, facts()).outcome).toBe('UNKNOWN');
      expect(
        one(
          licence,
          facts({ existingLicence: { licenceNumber: 'B123', classes: [] } }),
        ).outcome,
      ).toBe('MET');
      expect(one(classRule, facts()).outcome).toBe('UNKNOWN');
    });

    it('checks recorded classes', () => {
      const held = (code: string) =>
        facts({
          existingLicence: {
            licenceNumber: null,
            classes: [{ code, firstObtainedAt: null }],
          },
        });
      expect(one(classRule, held('B1')).outcome).toBe('MET');
      expect(one(classRule, held('A')).outcome).toBe('NOT_MET');
    });
  });

  describe('licence holding period', () => {
    const holding = rule({
      ruleType: 'MINIMUM_LICENCE_HOLDING_PERIOD',
      parameters: { months: 24, qualifyingClassCodes: ['B', 'B1'] },
      evaluationPoint: 'DMT_APPLICATION',
    });
    const withB = (firstObtainedAt: string | null, over = {}) =>
      facts({
        existingLicence: {
          licenceNumber: 'B1',
          classes: [
            { code: 'A', firstObtainedAt: d('2010-01-01') },
            {
              code: 'B',
              firstObtainedAt: firstObtainedAt ? d(firstObtainedAt) : null,
            },
          ],
        },
        ...over,
      });

    it('counts from the qualifying class, at the actual DMT date', () => {
      // A (held since 2010) does not qualify: only B counts.
      const unknown = one(holding, withB('2025-06-10'));
      expect(unknown.outcome).toBe('UNKNOWN');
      expect(toIsoDate(unknown.earliestDate!)).toBe('2027-06-10');
      const notMet = one(
        holding,
        withB('2025-06-10', { dmtApplicationDate: d('2026-12-01') }),
      );
      expect(notMet).toMatchObject({
        outcome: 'NOT_MET',
        observed: { qualifyingSince: '2025-06-10', monthsHeld: 17 },
      });
      expect(
        one(
          holding,
          withB('2024-11-30', { dmtApplicationDate: d('2026-11-30') }),
        ).outcome,
      ).toBe('MET');
    });

    it('is unknown, not failed, when another qualifying class lacks a date', () => {
      const f = facts({
        dmtApplicationDate: d('2026-12-01'),
        existingLicence: {
          licenceNumber: null,
          classes: [
            { code: 'B', firstObtainedAt: d('2025-06-10') },
            { code: 'B1', firstObtainedAt: null },
          ],
        },
      });
      expect(one(holding, f).outcome).toBe('UNKNOWN');
    });

    it('is unknown when the qualifying date is not recorded', () => {
      expect(
        one(holding, withB(null, { dmtApplicationDate: d('2026-12-01') }))
          .outcome,
      ).toBe('UNKNOWN');
    });
  });

  describe('medical certificate age', () => {
    const age = rule({
      ruleType: 'MAXIMUM_MEDICAL_CERTIFICATE_AGE',
      parameters: { months: 6 },
      evaluationPoint: 'MEDICAL_ASSESSMENT',
    });
    const cert = (issued: string | null, expiry: string | null = null) => ({
      issuedDate: issued ? d(issued) : null,
      expiryDate: expiry ? d(expiry) : null,
    });
    const withCerts = (
      certs: [string, ReturnType<typeof cert> | null][],
      over: Partial<EligibilityFacts> = {},
    ) =>
      facts({
        requestedClasses: [B, C1],
        medicalCertificates: new Map(certs),
        ...over,
      });

    it('is not yet applicable until a result is recorded', () => {
      expect(one(age, withCerts([])).outcome).toBe('NOT_YET_APPLICABLE');
    });

    it('is unknown when a class or the issue date is missing', () => {
      expect(one(age, withCerts([[B.id, cert('2026-11-01')]])).outcome).toBe(
        'UNKNOWN',
      );
      expect(
        one(
          age,
          withCerts([
            [B.id, cert(null)],
            [C1.id, cert('2026-11-01')],
          ]),
        ).outcome,
      ).toBe('UNKNOWN');
    });

    it('checks the oldest certificate against the DMT date, with calendar months', () => {
      const both = (dmt: string) =>
        one(
          age,
          withCerts(
            [
              [B.id, cert('2026-08-31')],
              [C1.id, cert('2026-10-01')],
            ],
            { dmtApplicationDate: d(dmt) },
          ),
        );
      // 31 Aug + 6 months = 28 Feb (month-end clamp), not +180 days.
      expect(both('2027-02-28')).toMatchObject({
        outcome: 'MET',
        observed: {
          certificateIssuedDate: '2026-08-31',
          indicativeLatestSubmissionDate: '2027-02-28',
          recordedExpiryDate: null,
        },
      });
      expect(both('2027-03-01').outcome).toBe('NOT_MET');
    });

    it('waits for the DMT date (no preview against today), and honours a recorded expiry', () => {
      const certs: [string, ReturnType<typeof cert>][] = [
        [B.id, cert('2026-11-01', '2026-12-01')],
        [C1.id, cert('2026-11-01')],
      ];
      expect(one(age, withCerts(certs))).toMatchObject({
        outcome: 'UNKNOWN',
        observed: {
          indicativeLatestSubmissionDate: '2027-05-01',
          recordedExpiryDate: '2026-12-01',
        },
      });
      expect(
        one(age, withCerts(certs, { dmtApplicationDate: d('2026-12-02') }))
          .outcome,
      ).toBe('NOT_MET');
    });

    it('scopes a class rule to that class only', () => {
      const scoped = { ...age, vehicleClasses: [C1] };
      const f = withCerts([[C1.id, cert('2026-11-01')]], {
        dmtApplicationDate: d('2026-12-01'),
      });
      expect(one(scoped, f).outcome).toBe('MET');
    });

    it('keeps the fingerprint independent of the clock and of class order', () => {
      const f = withCerts([
        [B.id, cert('2026-11-01')],
        [C1.id, cert('2026-11-01')],
      ]);
      const fp = one(age, f).fingerprint;
      expect(one(age, { ...f, today: d('2027-09-01') }).fingerprint).toBe(fp);
      expect(one(age, { ...f, requestedClasses: [C1, B] }).fingerprint).toBe(
        fp,
      );
    });
  });

  it('marks permit rules as not yet applicable', () => {
    for (const ruleType of [
      'MINIMUM_PERMIT_HOLDING_PERIOD',
      'MAXIMUM_PERMIT_VALIDITY',
    ] as const) {
      expect(
        one(rule({ ruleType, parameters: { months: 3 } }), facts()).outcome,
      ).toBe('NOT_YET_APPLICABLE');
    }
  });

  describe('fingerprints', () => {
    const age = rule({
      ruleType: 'MINIMUM_AGE',
      parameters: { years: 17 },
      evaluationPoint: 'WRITTEN_TEST',
    });
    const fp = (r: RuleToEvaluate, f: EligibilityFacts) =>
      one(r, f).fingerprint;

    it('ignore the clock and unrelated facts', () => {
      expect(fp(age, facts())).toBe(
        fp(age, facts({ today: d('2027-01-20'), heightCm: 180 })),
      );
      expect(fp(age, facts())).toMatch(/^[0-9a-f]{64}$/);
    });

    it('change with the facts the rule uses and its outcome', () => {
      expect(fp(age, facts())).not.toBe(
        fp(age, facts({ dateOfBirth: d('2009-03-16') })),
      );
      const registration = rule({
        ruleType: 'MINIMUM_AGE',
        parameters: { years: 18 },
      });
      // Turning 18 flips the outcome, so the review goes stale then.
      expect(fp(registration, facts({ today: d('2027-03-14') }))).toBe(
        fp(registration, facts()),
      );
      expect(fp(registration, facts({ today: d('2027-03-15') }))).not.toBe(
        fp(registration, facts()),
      );
      // Recording a non-qualifying held class doesn't touch the class rule.
      const classRule = rule({
        ruleType: 'EXISTING_VEHICLE_CLASS_REQUIRED',
        parameters: { anyOfClassCodes: ['B'] },
      });
      const holding = (codes: string[]) =>
        facts({
          existingLicence: {
            licenceNumber: null,
            classes: codes.map((code) => ({ code, firstObtainedAt: null })),
          },
        });
      expect(fp(classRule, holding(['B']))).toBe(
        fp(classRule, holding(['B', 'A'])),
      );
      // A class-scoped informational review only depends on its class.
      const scoped = rule({ vehicleClasses: [C1] });
      expect(
        evaluateRule(scoped, facts({ requestedClasses: [C1] }))[0]!.fingerprint,
      ).toBe(
        evaluateRule(scoped, facts({ requestedClasses: [C1, C] }))[0]!
          .fingerprint,
      );
      // Informational reviews depend on the requested classes.
      expect(fp(rule({}), facts())).not.toBe(
        fp(rule({}), facts({ requestedClasses: [B, C1] })),
      );
    });
  });
});
