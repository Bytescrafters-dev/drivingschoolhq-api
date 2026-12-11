import type {
  EligibilityOutcome,
  EligibilityRuleType,
} from '../../../generated/prisma/enums.js';

/**
 * Practical-test timing for one class (Chunk 13C): the waiting period and
 * the minimum age, from the pinned guidelines evaluated at a proposed date
 * for that class only (so A and B never wait for B1). Pure. It is the
 * age-and-waiting date, never a guarantee of a valid test date: permit
 * validity, medical and other conditions are separate checks.
 *
 * A missing rule is NOT_CONFIGURED (never "zero months / zero years"), and
 * an unknown input makes the combined earliest date null.
 */
export interface TimingGuideline {
  ruleType: EligibilityRuleType;
  outcome: EligibilityOutcome;
  earliestDate: Date | null;
}

export type ComponentStatus = 'MET' | 'NOT_MET' | 'UNKNOWN' | 'NOT_CONFIGURED';

export type TimingCondition =
  | 'MINIMUM_LEARNER_PERIOD_NOT_MET'
  | 'LEARNER_PERIOD_UNKNOWN'
  | 'WAITING_PERIOD_RULE_NOT_CONFIGURED'
  | 'MINIMUM_AGE_NOT_MET'
  | 'MINIMUM_AGE_UNKNOWN'
  | 'MINIMUM_AGE_RULE_NOT_CONFIGURED'
  | 'NO_QUALIFYING_DATE_IN_VALIDITY_WINDOW';

export interface PracticalTiming {
  waitingPeriod: ComponentStatus;
  waitingPeriodEndsOn: Date | null;
  minimumAge: ComponentStatus;
  minimumAgeReachedOn: Date | null;
  /** max(waiting end, minimum-age date); null when either is unknown. */
  earliestPracticalTestDate: Date | null;
  /** true / false, or null when it can't be told. */
  timingRequirementsMet: boolean | null;
  conditions: TimingCondition[];
}

export function practicalTiming(
  guidelines: TimingGuideline[],
  effectiveUntil: Date | null,
): PracticalTiming {
  const waiting = component(
    guidelines.filter((g) => g.ruleType === 'MINIMUM_PERMIT_HOLDING_PERIOD'),
  );
  const age = component(guidelines.filter((g) => g.ruleType === 'MINIMUM_AGE'));
  const conditions: TimingCondition[] = [];
  if (waiting.status === 'NOT_MET')
    conditions.push('MINIMUM_LEARNER_PERIOD_NOT_MET');
  if (waiting.status === 'UNKNOWN') conditions.push('LEARNER_PERIOD_UNKNOWN');
  if (waiting.status === 'NOT_CONFIGURED') {
    conditions.push('WAITING_PERIOD_RULE_NOT_CONFIGURED');
  }
  if (age.status === 'NOT_MET') conditions.push('MINIMUM_AGE_NOT_MET');
  if (age.status === 'UNKNOWN') conditions.push('MINIMUM_AGE_UNKNOWN');
  if (age.status === 'NOT_CONFIGURED') {
    conditions.push('MINIMUM_AGE_RULE_NOT_CONFIGURED');
  }
  const earliest =
    waiting.date && age.date
      ? waiting.date >= age.date
        ? waiting.date
        : age.date
      : null;
  if (earliest && effectiveUntil && earliest > effectiveUntil) {
    conditions.push('NO_QUALIFYING_DATE_IN_VALIDITY_WINDOW');
  }
  const statuses = [waiting.status, age.status];
  return {
    waitingPeriod: waiting.status,
    waitingPeriodEndsOn: waiting.date,
    minimumAge: age.status,
    minimumAgeReachedOn: age.date,
    earliestPracticalTestDate: earliest,
    timingRequirementsMet: statuses.includes('NOT_MET')
      ? false
      : statuses.every((s) => s === 'MET')
        ? true
        : null,
    conditions,
  };
}

/** Several rules of one type combine: all must be met, the latest date wins. */
function component(rules: TimingGuideline[]): {
  status: ComponentStatus;
  date: Date | null;
} {
  if (rules.length === 0) return { status: 'NOT_CONFIGURED', date: null };
  const dates = rules.map((r) => r.earliestDate);
  const date = dates.every((d): d is Date => d !== null)
    ? dates.reduce((a, b) => (a >= b ? a : b))
    : null;
  const outcomes = rules.map((r) => r.outcome);
  const status: ComponentStatus = outcomes.includes('NOT_MET')
    ? 'NOT_MET'
    : outcomes.every((o) => o === 'MET')
      ? 'MET'
      : 'UNKNOWN';
  return { status, date };
}
