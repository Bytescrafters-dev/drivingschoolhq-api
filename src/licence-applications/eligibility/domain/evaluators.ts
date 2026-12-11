import { createHash } from 'node:crypto';
import {
  addCalendarMonths,
  addCalendarYears,
  fullMonthsBetween,
  fullYearsBetween,
  toIsoDate,
} from '../../../common/time/calendar-date.js';
import type {
  EligibilityEvaluationPoint,
  EligibilityOutcome,
  EligibilityRuleType,
} from '../../../generated/prisma/enums.js';

/**
 * Advisory guideline evaluation (Chunk 9D). Pure: the facts come from the
 * application (snapshot, recorded existing licence, requested classes, DMT
 * date) and "today". Missing data is UNKNOWN, never MET; rules for events
 * that haven't happened yet are NOT_YET_APPLICABLE (with a labelled earliest
 * date where one can be computed); informational rules are NOT_EVALUATED.
 * Nothing here is an official DMT decision.
 */

export interface EligibilityFacts {
  today: Date;
  dateOfBirth: Date;
  heightCm: number | null;
  /** null = no existing licence recorded. */
  existingLicence: {
    licenceNumber: string | null;
    classes: { code: string; firstObtainedAt: Date | null }[];
  } | null;
  /** Requested classes still on the application (not withdrawn). */
  requestedClasses: { id: string; code: string }[];
  dmtApplicationDate: Date | null;
  /**
   * Dates of not-yet-recorded events to evaluate at (e.g. a proposed written
   * test date). Absent for guideline reviews (they stay NOT_YET_APPLICABLE).
   */
  eventDates?: Partial<Record<EligibilityEvaluationPoint, Date>>;
  /**
   * The current medical result's certificate per requested class (keyed by
   * vehicle class id); absent/null = no recorded result for the class.
   */
  medicalCertificates: ReadonlyMap<
    string,
    { issuedDate: Date | null; expiryDate: Date | null } | null
  >;
}

export interface RuleToEvaluate {
  id: string;
  ruleType: EligibilityRuleType;
  parameters: unknown;
  evaluationPoint: EligibilityEvaluationPoint;
  /** Empty = applies to the whole application. */
  vehicleClasses: { id: string; code: string }[];
}

export interface Evaluation {
  ruleId: string;
  /** "application" or "class:<vehicleClassId>". */
  scopeKey: string;
  vehicleClass: { id: string; code: string } | null;
  outcome: EligibilityOutcome;
  /** The date the rule was checked against (today, the DMT date…). */
  referenceDate: Date | null;
  /** Preview: the earliest date the guideline would be met. */
  earliestDate: Date | null;
  /** What the case shows (no identity numbers, no date of birth). */
  observed: Record<string, unknown> | null;
  /** Canonical hash of the rule, scope, relevant facts and outcome. */
  fingerprint: string;
}

interface Result {
  outcome: EligibilityOutcome;
  referenceDate?: Date | null;
  earliestDate?: Date | null;
  observed?: Record<string, unknown> | null;
  /** The facts this result depends on (fingerprinted, never stored raw). */
  inputs: Record<string, unknown>;
}

/** One evaluation per scope the rule applies to (none: not applicable). */
export function evaluateRule(
  rule: RuleToEvaluate,
  facts: EligibilityFacts,
): Evaluation[] {
  const scopes: {
    key: string;
    vehicleClass: { id: string; code: string } | null;
  }[] =
    rule.vehicleClasses.length === 0
      ? [{ key: 'application', vehicleClass: null }]
      : facts.requestedClasses
          .filter((c) => rule.vehicleClasses.some((r) => r.id === c.id))
          .map((c) => ({ key: `class:${c.id}`, vehicleClass: c }));
  return scopes.map((scope) => {
    const result = evaluate(rule, facts, scope.vehicleClass);
    return {
      ruleId: rule.id,
      scopeKey: scope.key,
      vehicleClass: scope.vehicleClass,
      outcome: result.outcome,
      referenceDate: result.referenceDate ?? null,
      earliestDate: result.earliestDate ?? null,
      observed: result.observed ?? null,
      fingerprint: fingerprint({
        rule: rule.id,
        scope: scope.key,
        outcome: result.outcome,
        inputs: result.inputs,
      }),
    };
  });
}

function evaluate(
  rule: RuleToEvaluate,
  facts: EligibilityFacts,
  scopeClass: { id: string; code: string } | null,
): Result {
  const p = (rule.parameters ?? {}) as Record<string, unknown>;
  switch (rule.ruleType) {
    case 'INFORMATIONAL':
      // "Review the class combination" depends on what is requested (for a
      // class-scoped rule: on that class only).
      return {
        outcome: 'NOT_EVALUATED',
        inputs: {
          classes: scopeClass
            ? [scopeClass.code]
            : facts.requestedClasses.map((c) => c.code).sort(),
        },
      };
    case 'MINIMUM_AGE':
      return minimumAge(rule.evaluationPoint, p.years as number, facts);
    case 'MINIMUM_HEIGHT':
      return minimumHeight(
        rule.evaluationPoint,
        p.centimetres as number,
        facts,
      );
    case 'EXISTING_LICENCE_REQUIRED':
      return existingLicence(facts);
    case 'EXISTING_VEHICLE_CLASS_REQUIRED':
      return existingClass(p.anyOfClassCodes as string[], facts);
    case 'MINIMUM_LICENCE_HOLDING_PERIOD':
      return holdingPeriod(
        rule.evaluationPoint,
        p.months as number,
        p.qualifyingClassCodes as string[],
        facts,
      );
    case 'MAXIMUM_MEDICAL_CERTIFICATE_AGE':
      return certificateAge(p.months as number, facts, scopeClass);
    case 'MINIMUM_PERMIT_HOLDING_PERIOD':
    case 'MAXIMUM_PERMIT_VALIDITY':
      // Needs learner-permit records (a later module).
      return { outcome: 'NOT_YET_APPLICABLE', inputs: {} };
  }
}

/**
 * Medical certificate age (Chunk 10): the certificate must be no older than
 * the configured calendar months at the DMT application (the brief's
 * submission point). A class-scoped rule uses that class's current
 * certificate; otherwise every requested class's, the oldest issue date
 * counting. Nothing recorded yet: NOT_YET_APPLICABLE (as before medical
 * records existed); partly recorded, an issue date missing or no DMT date
 * yet: UNKNOWN (with the indicative latest date when known). A recorded
 * official expiry also applies. The indicative date is guidance, never an
 * expiry. Never evaluated against "today", so it doesn't change by itself.
 */
function certificateAge(
  months: number,
  facts: EligibilityFacts,
  scopeClass: { id: string; code: string } | null,
): Result {
  const classes = (scopeClass ? [scopeClass] : facts.requestedClasses)
    .slice()
    .sort((a, b) => a.code.localeCompare(b.code));
  const certificates = classes.map(
    (c) => facts.medicalCertificates.get(c.id) ?? null,
  );
  if (certificates.every((c) => c === null)) {
    return { outcome: 'NOT_YET_APPLICABLE', inputs: {} };
  }
  const inputs: Record<string, unknown> = {
    months,
    dmtApplicationDate: isoOrNull(facts.dmtApplicationDate),
    certificates: classes.map((c, i) => ({
      class: c.code,
      issuedDate: isoOrNull(certificates[i]?.issuedDate ?? null),
      expiryDate: isoOrNull(certificates[i]?.expiryDate ?? null),
    })),
  };
  if (certificates.some((c) => c === null || c.issuedDate === null)) {
    return {
      outcome: 'UNKNOWN',
      observed: {
        classesWithoutCertificateDate: certificates.filter(
          (c) => c === null || c.issuedDate === null,
        ).length,
      },
      inputs,
    };
  }
  const issued = new Date(
    Math.min(...certificates.map((c) => c!.issuedDate!.getTime())),
  );
  const expiries = certificates
    .map((c) => c!.expiryDate)
    .filter((e): e is Date => e !== null);
  const expiry =
    expiries.length > 0
      ? new Date(Math.min(...expiries.map((e) => e.getTime())))
      : null;
  const latest = addCalendarMonths(issued, months);
  const observed = {
    certificateIssuedDate: toIsoDate(issued),
    indicativeLatestSubmissionDate: toIsoDate(latest),
    recordedExpiryDate: isoOrNull(expiry),
  };
  const reference = facts.dmtApplicationDate;
  if (!reference) return { outcome: 'UNKNOWN', observed, inputs };
  const met = reference <= latest && (expiry === null || reference <= expiry);
  return {
    outcome: met ? 'MET' : 'NOT_MET',
    referenceDate: reference,
    observed,
    inputs,
  };
}

function isoOrNull(date: Date | null): string | null {
  return date ? toIsoDate(date) : null;
}

/**
 * The date a rule is checked against: today at registration, the actual DMT
 * application date for DMT_APPLICATION (null until recorded), null for
 * future events.
 */
function referenceDateFor(
  point: EligibilityEvaluationPoint,
  facts: EligibilityFacts,
): { date: Date | null; due: boolean } {
  const event = facts.eventDates?.[point];
  if (event) return { date: event, due: true };
  if (point === 'REGISTRATION') return { date: facts.today, due: true };
  if (point === 'DMT_APPLICATION') {
    return { date: facts.dmtApplicationDate, due: true };
  }
  return { date: null, due: false };
}

function minimumAge(
  point: EligibilityEvaluationPoint,
  years: number,
  facts: EligibilityFacts,
): Result {
  const earliestDate = addCalendarYears(facts.dateOfBirth, years);
  const { date, due } = referenceDateFor(point, facts);
  const inputs: Record<string, unknown> = {
    dateOfBirth: toIsoDate(facts.dateOfBirth),
    ...(point === 'DMT_APPLICATION' ? { at: iso(date) } : {}),
  };
  if (!due) return { outcome: 'NOT_YET_APPLICABLE', earliestDate, inputs };
  if (!date) return { outcome: 'UNKNOWN', earliestDate, inputs };
  return {
    outcome: earliestDate <= date ? 'MET' : 'NOT_MET',
    referenceDate: date,
    earliestDate,
    observed: { ageYears: fullYearsBetween(facts.dateOfBirth, date) },
    inputs,
  };
}

function minimumHeight(
  point: EligibilityEvaluationPoint,
  centimetres: number,
  facts: EligibilityFacts,
): Result {
  const inputs = { heightCm: facts.heightCm };
  const observed =
    facts.heightCm === null ? null : { heightCm: facts.heightCm };
  if (point !== 'REGISTRATION') {
    return { outcome: 'NOT_YET_APPLICABLE', observed, inputs };
  }
  if (facts.heightCm === null) return { outcome: 'UNKNOWN', inputs };
  return {
    outcome: facts.heightCm >= centimetres ? 'MET' : 'NOT_MET',
    referenceDate: facts.today,
    observed,
    inputs,
  };
}

function existingLicence(facts: EligibilityFacts): Result {
  const licence = facts.existingLicence;
  const recorded =
    licence !== null &&
    (licence.licenceNumber !== null || licence.classes.length > 0);
  return {
    // Nothing recorded: unknown, never assumed absent.
    outcome: recorded ? 'MET' : 'UNKNOWN',
    observed: recorded ? { recorded: true } : null,
    inputs: { recorded },
  };
}

function existingClass(
  anyOfClassCodes: string[],
  facts: EligibilityFacts,
): Result {
  const held = (facts.existingLicence?.classes ?? []).map((c) => c.code);
  const matching = held.filter((code) => anyOfClassCodes.includes(code)).sort();
  // Only the matching classes decide the outcome: recording another held
  // class doesn't change the review.
  const inputs = { recorded: held.length > 0, matching };
  if (held.length === 0) return { outcome: 'UNKNOWN', inputs };
  return {
    outcome: matching.length > 0 ? 'MET' : 'NOT_MET',
    observed: { heldClassCodes: [...held].sort() },
    inputs,
  };
}

function holdingPeriod(
  point: EligibilityEvaluationPoint,
  months: number,
  qualifying: string[],
  facts: EligibilityFacts,
): Result {
  const held = (facts.existingLicence?.classes ?? []).filter((c) =>
    qualifying.includes(c.code),
  );
  const dates = held
    .map((c) => c.firstObtainedAt)
    .filter((d): d is Date => d !== null)
    .sort((a, b) => a.getTime() - b.getTime());
  const { date } = referenceDateFor(point, facts);
  const inputs = {
    qualifying: held.map((c) => `${c.code}:${iso(c.firstObtainedAt)}`).sort(),
    at: point === 'DMT_APPLICATION' ? iso(date) : 'today',
    recorded: (facts.existingLicence?.classes.length ?? 0) > 0,
  };
  if (held.length === 0) {
    // A recorded licence without a qualifying class doesn't qualify; no
    // licence recorded is unknown.
    return {
      outcome: inputs.recorded ? 'NOT_MET' : 'UNKNOWN',
      inputs,
    };
  }
  // The longest-held known qualifying class counts. A qualifying class with
  // an unknown date might qualify, so without a MET it makes the result
  // UNKNOWN rather than NOT_MET.
  const missingDate = held.some((c) => c.firstObtainedAt === null);
  const since = dates[0];
  if (!since) return { outcome: 'UNKNOWN', inputs };
  const earliestDate = addCalendarMonths(since, months);
  const observedSince = { qualifyingSince: toIsoDate(since) };
  if (!date) {
    return {
      outcome: 'UNKNOWN',
      earliestDate,
      observed: observedSince,
      inputs,
    };
  }
  const met = earliestDate <= date;
  return {
    outcome: met ? 'MET' : missingDate ? 'UNKNOWN' : 'NOT_MET',
    referenceDate: date,
    earliestDate,
    observed: { ...observedSince, monthsHeld: fullMonthsBetween(since, date) },
    // Against today (REGISTRATION) the fingerprinted outcome changes when the
    // threshold is crossed; the clock itself is never part of it.
    inputs,
  };
}

function iso(date: Date | null): string | null {
  return date ? toIsoDate(date) : null;
}

/** sha256 of canonical JSON (sorted keys): stable across runs and orders. */
export function fingerprint(value: unknown): string {
  return createHash('sha256').update(canonical(value)).digest('hex');
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value as object)
      .sort()
      .map(
        (key) =>
          `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`,
      )
      .join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}
