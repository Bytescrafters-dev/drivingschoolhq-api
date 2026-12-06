import {
  EligibilityEvaluationPoint as Point,
  EligibilityRuleType as Rule,
} from '../../../generated/prisma/enums.js';
import {
  parseRuleParameters,
  RULE_TYPES,
  referencedClassCodes,
  RuleParameterError,
} from './eligibility-rule-parameters.js';

describe('eligibility rule parameters', () => {
  it('accepts the typed parameters of each rule type', () => {
    expect(parseRuleParameters(Rule.INFORMATIONAL, {})).toEqual({});
    expect(parseRuleParameters(Rule.MINIMUM_AGE, { years: 17 })).toEqual({
      years: 17,
    });
    expect(
      parseRuleParameters(Rule.MINIMUM_HEIGHT, { centimetres: 147.32 }),
    ).toEqual({ centimetres: 147.32 });
    expect(
      parseRuleParameters(Rule.MINIMUM_LICENCE_HOLDING_PERIOD, {
        months: 24,
        qualifyingClassCodes: [' b', 'B1', 'b'],
      }),
    ).toEqual({ months: 24, qualifyingClassCodes: ['B', 'B1'] });
    expect(
      parseRuleParameters(Rule.MAXIMUM_MEDICAL_CERTIFICATE_AGE, { months: 6 }),
    ).toEqual({ months: 6 });
  });

  it.each([
    [Rule.MINIMUM_AGE, { years: 17.5 }, 'years must be a whole number'],
    [Rule.MINIMUM_AGE, { years: 0 }, 'years must be a whole number'],
    [Rule.MINIMUM_AGE, { age: 17 }, 'unknown parameter: age'],
    [Rule.MINIMUM_HEIGHT, { centimetres: 147.321 }, 'at most 2 decimals'],
    [Rule.MINIMUM_HEIGHT, { centimetres: '150' }, 'centimetres must be'],
    [Rule.INFORMATIONAL, { note: 'x' }, 'takes no parameters'],
    [
      Rule.EXISTING_VEHICLE_CLASS_REQUIRED,
      { anyOfClassCodes: [] },
      'non-empty list',
    ],
    [Rule.MINIMUM_PERMIT_HOLDING_PERIOD, { months: 121 }, 'from 1 to 120'],
  ])('rejects invalid %s parameters %j', (ruleType, raw, message) => {
    expect(() => parseRuleParameters(ruleType, raw)).toThrow(
      RuleParameterError,
    );
    expect(() => parseRuleParameters(ruleType, raw)).toThrow(message);
  });

  it('accepts every two-decimal height (no floating-point false negatives)', () => {
    for (const centimetres of [147.55, 152.45, 150.1, 152.4, 249.99]) {
      expect(parseRuleParameters(Rule.MINIMUM_HEIGHT, { centimetres })).toEqual(
        { centimetres },
      );
    }
    for (let hundredths = 14000; hundredths <= 16000; hundredths++) {
      expect(() =>
        parseRuleParameters(Rule.MINIMUM_HEIGHT, {
          centimetres: hundredths / 100,
        }),
      ).not.toThrow();
    }
  });

  it('rejects non-object parameters (never expressions)', () => {
    for (const raw of [null, 'age >= 17', [17], 17]) {
      expect(() => parseRuleParameters(Rule.MINIMUM_AGE, raw)).toThrow(
        'parameters must be an object',
      );
    }
  });

  it('names the vehicle classes a rule refers to', () => {
    expect(
      referencedClassCodes(
        parseRuleParameters(Rule.EXISTING_VEHICLE_CLASS_REQUIRED, {
          anyOfClassCodes: ['b', 'b1'],
        }),
      ),
    ).toEqual(['B', 'B1']);
    expect(referencedClassCodes({ years: 18 })).toEqual([]);
  });

  it('restricts where rules can be evaluated', () => {
    expect(RULE_TYPES[Rule.MINIMUM_PERMIT_HOLDING_PERIOD].points).toEqual([
      Point.PRACTICAL_TEST,
    ]);
    expect(RULE_TYPES[Rule.MINIMUM_HEIGHT].points).not.toContain(
      Point.WRITTEN_TEST,
    );
    expect(RULE_TYPES[Rule.INFORMATIONAL].points).toEqual(Object.values(Point));
  });
});
