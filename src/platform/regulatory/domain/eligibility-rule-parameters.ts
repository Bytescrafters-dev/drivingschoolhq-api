import {
  EligibilityEvaluationPoint as Point,
  EligibilityRuleType as Rule,
} from '../../../generated/prisma/enums.js';

/** Typed parameters per rule type. Values only, never expressions. */
export type RuleParameters =
  | Record<string, never>
  | { years: number }
  | { centimetres: number }
  | { anyOfClassCodes: string[] }
  | { months: number; qualifyingClassCodes: string[] }
  | { months: number };

interface RuleTypeSpec {
  /** Evaluation points this rule type can meaningfully be checked at. */
  points: readonly Point[];
  /** Needs the applicant's existing licence details. */
  usesExistingLicence: boolean;
  /** Human description of the parameters (for the admin UI). */
  parameters: Readonly<Record<string, string>>;
  parse(raw: Record<string, unknown>): RuleParameters;
}

const ALL_POINTS = Object.values(Point);

/** Thrown for invalid parameters; the caller names the rule. */
export class RuleParameterError extends Error {}

export const RULE_TYPES: Readonly<Record<Rule, RuleTypeSpec>> = {
  [Rule.INFORMATIONAL]: {
    points: ALL_POINTS,
    usesExistingLicence: false,
    parameters: {},
    parse: (raw) => {
      only(raw, []);
      return {};
    },
  },
  [Rule.MINIMUM_AGE]: {
    points: [
      Point.REGISTRATION,
      Point.DMT_APPLICATION,
      Point.WRITTEN_TEST,
      Point.LEARNER_PERMIT,
      Point.PRACTICAL_TEST,
    ],
    usesExistingLicence: false,
    parameters: { years: 'whole years, 1–100' },
    parse: (raw) => {
      only(raw, ['years']);
      return { years: integer(raw.years, 'years', 1, 100) };
    },
  },
  [Rule.MINIMUM_HEIGHT]: {
    points: [Point.REGISTRATION, Point.MEDICAL_ASSESSMENT],
    usesExistingLicence: false,
    parameters: { centimetres: 'centimetres, 50–250, up to 2 decimals' },
    parse: (raw) => {
      only(raw, ['centimetres']);
      const value = raw.centimetres;
      if (
        typeof value !== 'number' ||
        !Number.isFinite(value) ||
        value < 50 ||
        value > 250 ||
        // Two decimals at most, without floating-point false negatives
        // (147.55 * 100 is 14754.999…).
        Number(value.toFixed(2)) !== value
      ) {
        throw new RuleParameterError(
          'centimetres must be a number from 50 to 250 with at most 2 decimals',
        );
      }
      return { centimetres: value };
    },
  },
  [Rule.EXISTING_LICENCE_REQUIRED]: {
    points: [Point.REGISTRATION, Point.DMT_APPLICATION],
    usesExistingLicence: true,
    parameters: {},
    parse: (raw) => {
      only(raw, []);
      return {};
    },
  },
  [Rule.EXISTING_VEHICLE_CLASS_REQUIRED]: {
    points: [Point.REGISTRATION, Point.DMT_APPLICATION],
    usesExistingLicence: true,
    parameters: {
      anyOfClassCodes: 'vehicle class codes; holding any one of them is enough',
    },
    parse: (raw) => {
      only(raw, ['anyOfClassCodes']);
      return {
        anyOfClassCodes: classCodes(raw.anyOfClassCodes, 'anyOfClassCodes'),
      };
    },
  },
  [Rule.MINIMUM_LICENCE_HOLDING_PERIOD]: {
    points: [Point.REGISTRATION, Point.DMT_APPLICATION],
    usesExistingLicence: true,
    parameters: {
      months: 'calendar months, 1–240',
      qualifyingClassCodes:
        'vehicle class codes; counted from when any of them was first obtained',
    },
    parse: (raw) => {
      only(raw, ['months', 'qualifyingClassCodes']);
      return {
        months: integer(raw.months, 'months', 1, 240),
        qualifyingClassCodes: classCodes(
          raw.qualifyingClassCodes,
          'qualifyingClassCodes',
        ),
      };
    },
  },
  [Rule.MINIMUM_PERMIT_HOLDING_PERIOD]: {
    points: [Point.PRACTICAL_TEST],
    usesExistingLicence: false,
    parameters: { months: 'calendar months, 1–120' },
    parse: monthsOnly,
  },
  [Rule.MAXIMUM_PERMIT_VALIDITY]: {
    points: [Point.LEARNER_PERMIT, Point.PRACTICAL_TEST],
    usesExistingLicence: false,
    parameters: { months: 'calendar months, 1–120' },
    parse: monthsOnly,
  },
  [Rule.MAXIMUM_MEDICAL_CERTIFICATE_AGE]: {
    points: [Point.MEDICAL_ASSESSMENT, Point.DMT_APPLICATION],
    usesExistingLicence: false,
    parameters: { months: 'calendar months, 1–120' },
    parse: monthsOnly,
  },
};

/**
 * Validates and normalizes parameters for a rule type (class codes
 * uppercased and de-duplicated). Throws RuleParameterError.
 */
export function parseRuleParameters(
  ruleType: Rule,
  raw: unknown,
): RuleParameters {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    throw new RuleParameterError('parameters must be an object');
  }
  return RULE_TYPES[ruleType].parse(raw as Record<string, unknown>);
}

/** Class codes a rule's parameters refer to (checked against the catalogue). */
export function referencedClassCodes(parameters: RuleParameters): string[] {
  if ('anyOfClassCodes' in parameters) return parameters.anyOfClassCodes;
  if ('qualifyingClassCodes' in parameters) {
    return parameters.qualifyingClassCodes;
  }
  return [];
}

function monthsOnly(raw: Record<string, unknown>): RuleParameters {
  only(raw, ['months']);
  return { months: integer(raw.months, 'months', 1, 120) };
}

function only(raw: Record<string, unknown>, allowed: string[]): void {
  const unknown = Object.keys(raw).filter((key) => !allowed.includes(key));
  if (unknown.length > 0) {
    throw new RuleParameterError(
      allowed.length === 0
        ? 'this rule type takes no parameters'
        : `unknown parameter: ${unknown.join(', ')} (allowed: ${allowed.join(', ')})`,
    );
  }
}

function integer(value: unknown, name: string, min: number, max: number) {
  if (
    !Number.isInteger(value) ||
    (value as number) < min ||
    (value as number) > max
  ) {
    throw new RuleParameterError(
      `${name} must be a whole number from ${min} to ${max}`,
    );
  }
  return value as number;
}

function classCodes(value: unknown, name: string): string[] {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.length > 20 ||
    value.some((code) => typeof code !== 'string' || code.trim() === '')
  ) {
    throw new RuleParameterError(
      `${name} must be a non-empty list of vehicle class codes`,
    );
  }
  return [
    ...new Set((value as string[]).map((code) => code.trim().toUpperCase())),
  ];
}
