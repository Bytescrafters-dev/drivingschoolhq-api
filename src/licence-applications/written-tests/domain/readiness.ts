import { createHash } from 'node:crypto';
import type {
  EligibilityOutcome,
  LicenceApplicationStatus,
  StageApplicability,
  StageProgressStatus,
} from '../../../generated/prisma/enums.js';

/**
 * Readiness to record an official written test appointment (Chunk 12):
 * system blockers, advisory warnings, and which warnings staff must
 * acknowledge. Never an official eligibility decision. Pure.
 */

export interface ReadinessInput {
  applicationStatus: LicenceApplicationStatus;
  /** The WRITTEN_TEST stage's effective applicability (null: no stage). */
  applicability: StageApplicability | null;
  hasUnresolved: boolean;
  hasPass: boolean;
  theory: {
    applicability: StageApplicability | null;
    progressStatus: StageProgressStatus;
    summaryCode: string;
  } | null;
  /** Written-test-point guidelines evaluated at the proposed date. */
  guidelines: {
    ruleId: string;
    code: string;
    title: string;
    scopeKey: string;
    outcome: EligibilityOutcome;
    referenceDate: string | null;
    earliestDate: string | null;
  }[];
  medical: { summaryCode: string; progressStatus: StageProgressStatus } | null;
  missingDocuments: string[];
  /** Only for staff who see money; never blocks. */
  outstanding: string | null;
}

export interface ReadinessIssue {
  code: string;
  message: string;
  acknowledgementRequired: boolean;
  details: Record<string, unknown>;
}

export interface Readiness {
  blockers: { code: string; message: string }[];
  warnings: ReadinessIssue[];
  /** Over the warnings' codes and facts (no clock). */
  fingerprint: string;
}

export function evaluateReadiness(input: ReadinessInput): Readiness {
  const blockers: Readiness['blockers'] = [];
  if (input.applicationStatus !== 'ACTIVE') {
    blockers.push({
      code: 'APPLICATION_NOT_ACTIVE_FOR_EXAM',
      message: `Exams are scheduled for active applications (this one is ${input.applicationStatus})`,
    });
  }
  if (input.applicability === 'CONDITIONAL') {
    blockers.push({
      code: 'WRITTEN_TEST_REQUIREMENT_UNRESOLVED',
      message:
        'Confirm with the DMT whether the written test is required first',
    });
  } else if (
    input.applicability !== 'REQUIRED' &&
    input.applicability !== 'OPTIONAL'
  ) {
    blockers.push({
      code: 'WRITTEN_TEST_NOT_APPLICABLE',
      message: 'The written test is not needed for this application',
    });
  }
  if (input.hasUnresolved) {
    blockers.push({
      code: 'UNRESOLVED_WRITTEN_TEST_EXISTS',
      message: 'Record the outcome of the current appointment first',
    });
  }
  if (input.hasPass) {
    blockers.push({
      code: 'WRITTEN_TEST_ALREADY_PASSED',
      message: 'The written test is already passed',
    });
  }

  const warnings: ReadinessIssue[] = [];
  const theory = input.theory;
  if (
    theory &&
    (theory.applicability === 'REQUIRED' ||
      theory.applicability === 'OPTIONAL' ||
      theory.applicability === 'CONDITIONAL') &&
    theory.progressStatus !== 'COMPLETED'
  ) {
    warnings.push({
      code: 'THEORY_TRAINING_INCOMPLETE',
      message:
        theory.applicability === 'CONDITIONAL'
          ? 'Written test training is waiting for its applicability to be confirmed'
          : 'Written test training is not completed',
      acknowledgementRequired: true,
      details: {
        applicability: theory.applicability,
        progressStatus: theory.progressStatus,
        summaryCode: theory.summaryCode,
      },
    });
  }
  for (const g of input.guidelines) {
    if (g.outcome === 'MET' || g.outcome === 'NOT_EVALUATED') continue;
    warnings.push({
      code: 'REGULATORY_GUIDELINE',
      message: `${g.title}: ${g.outcome === 'NOT_MET' ? 'not met' : 'not known'} on the exam date`,
      acknowledgementRequired: true,
      details: {
        ruleId: g.ruleId,
        ruleCode: g.code,
        scopeKey: g.scopeKey,
        outcome: g.outcome,
        referenceDate: g.referenceDate,
        earliestDate: g.earliestDate,
      },
    });
  }
  if (input.medical && input.medical.progressStatus !== 'COMPLETED') {
    warnings.push({
      code: 'MEDICAL_NOT_CLEARED',
      message: 'The medical stage is not completed',
      acknowledgementRequired: false,
      details: { summaryCode: input.medical.summaryCode },
    });
  }
  if (input.missingDocuments.length > 0) {
    warnings.push({
      code: 'DOCUMENTS_NOT_COLLECTED',
      message: `Not collected: ${input.missingDocuments.join(', ')}`,
      acknowledgementRequired: false,
      details: { documents: input.missingDocuments },
    });
  }
  if (input.outstanding !== null) {
    warnings.push({
      code: 'OUTSTANDING_BALANCE',
      message: `Outstanding balance LKR ${input.outstanding} (does not block the exam)`,
      acknowledgementRequired: false,
      details: { outstanding: input.outstanding },
    });
  }
  return { blockers, warnings, fingerprint: fingerprintOf(warnings) };
}

/** Warnings needing acknowledgement, keyed by code (+ rule for guidelines). */
export function requiredAcknowledgements(readiness: Readiness): string[] {
  return readiness.warnings
    .filter((w) => w.acknowledgementRequired)
    .map((w) => warningKey(w));
}

export function warningKey(w: ReadinessIssue): string {
  return w.code === 'REGULATORY_GUIDELINE'
    ? `REGULATORY_GUIDELINE:${String(w.details.ruleCode)}`
    : w.code;
}

function fingerprintOf(warnings: ReadinessIssue[]): string {
  // Balance changes don't make a review stale (it is never a blocker).
  const relevant = warnings
    .filter((w) => w.code !== 'OUTSTANDING_BALANCE')
    .map((w) => ({ key: warningKey(w), details: w.details }))
    .sort((a, b) => a.key.localeCompare(b.key));
  return createHash('sha256').update(JSON.stringify(relevant)).digest('hex');
}
