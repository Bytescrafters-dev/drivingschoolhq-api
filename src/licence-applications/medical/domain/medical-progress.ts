import type { StageProgressStatus } from '../../../generated/prisma/enums.js';
import type { AssessmentFact, ClassCoverage } from './medical-coverage.js';

/**
 * The medical stage's progress, derived from the records (never set by
 * hand). Completed when every active class's current result is FIT or
 * FIT_WITH_RESTRICTIONS with nothing pending; an open appointment then only
 * adds a reassessment warning. Applicability (exempt, conditional) is
 * reported separately by the summary.
 */

export type MedicalReasonCode =
  | 'NO_ASSESSMENT'
  | 'APPOINTMENT_SCHEDULED'
  | 'AWAITING_RESULT'
  | 'CLASS_NOT_COVERED'
  | 'NOT_FIT_REPORTED'
  | 'FURTHER_ASSESSMENT_REQUIRED'
  | 'OUTCOME_UNKNOWN'
  | 'RESTRICTIONS_PENDING'
  | 'AUTHORITY_APPROVAL_PENDING'
  | 'CONFLICTING_RESULTS';

export type MedicalWarningCode =
  'REASSESSMENT_SCHEDULED' | 'REASSESSMENT_AWAITING_RESULT';

export type MedicalSummaryCode =
  | 'NO_ASSESSMENT'
  | 'APPOINTMENT_SCHEDULED'
  | 'AWAITING_RESULT'
  | 'ACTION_REQUIRED'
  | 'COMPLETED';

export interface MedicalProgress {
  progressStatus: StageProgressStatus;
  summaryCode: MedicalSummaryCode;
  /** Why the stage isn't complete (class codes where class-related). */
  reasons: { code: MedicalReasonCode; classCodes: string[] }[];
  warnings: MedicalWarningCode[];
}

/** Order reasons are listed in (most actionable first). */
const ORDER: MedicalReasonCode[] = [
  'CONFLICTING_RESULTS',
  'NOT_FIT_REPORTED',
  'FURTHER_ASSESSMENT_REQUIRED',
  'OUTCOME_UNKNOWN',
  'AUTHORITY_APPROVAL_PENDING',
  'RESTRICTIONS_PENDING',
  'CLASS_NOT_COVERED',
  'AWAITING_RESULT',
  'APPOINTMENT_SCHEDULED',
  'NO_ASSESSMENT',
];

/** What stops one class's current result from satisfying the stage. */
export function classBlockers(coverage: ClassCoverage): MedicalReasonCode[] {
  const current = coverage.current;
  if (!current) return ['CLASS_NOT_COVERED'];
  const blockers: MedicalReasonCode[] = [];
  if (coverage.conflict) blockers.push('CONFLICTING_RESULTS');
  if (current.outcome === 'NOT_FIT') blockers.push('NOT_FIT_REPORTED');
  if (current.outcome === 'FURTHER_ASSESSMENT_REQUIRED') {
    blockers.push('FURTHER_ASSESSMENT_REQUIRED');
  }
  if (current.outcome === 'UNKNOWN') blockers.push('OUTCOME_UNKNOWN');
  if (current.restrictionDetailsPending) blockers.push('RESTRICTIONS_PENDING');
  if (
    current.restrictions.some(
      (r) => r.restrictionType === 'FURTHER_AUTHORITY_APPROVAL_REQUIRED',
    )
  ) {
    blockers.push('AUTHORITY_APPROVAL_PENDING');
  }
  return blockers;
}

export function medicalProgress(
  coverage: ClassCoverage[],
  assessments: AssessmentFact[],
): MedicalProgress {
  const live = assessments.filter((a) => a.status !== 'CANCELLED');
  const scheduled = live.some((a) => a.status === 'SCHEDULED');
  const awaiting = live.some((a) => a.status === 'PENDING_RESULT');
  if (live.length === 0) {
    return {
      progressStatus: 'PENDING',
      summaryCode: 'NO_ASSESSMENT',
      reasons: [{ code: 'NO_ASSESSMENT', classCodes: [] }],
      warnings: [],
    };
  }

  const byCode = new Map<MedicalReasonCode, string[]>();
  for (const c of coverage) {
    for (const code of classBlockers(c)) {
      byCode.set(code, [...(byCode.get(code) ?? []), c.code]);
    }
  }
  if (coverage.length > 0 && byCode.size === 0) {
    return {
      progressStatus: 'COMPLETED',
      summaryCode: 'COMPLETED',
      reasons: [],
      warnings: [
        ...(scheduled ? (['REASSESSMENT_SCHEDULED'] as const) : []),
        ...(awaiting ? (['REASSESSMENT_AWAITING_RESULT'] as const) : []),
      ],
    };
  }

  if (awaiting) byCode.set('AWAITING_RESULT', []);
  if (scheduled) byCode.set('APPOINTMENT_SCHEDULED', []);
  const reasons = ORDER.filter((code) => byCode.has(code)).map((code) => ({
    code,
    classCodes: byCode.get(code)!,
  }));
  const onlyMissing = [...byCode.keys()].every((code) =>
    ['CLASS_NOT_COVERED', 'AWAITING_RESULT', 'APPOINTMENT_SCHEDULED'].includes(
      code,
    ),
  );
  return {
    progressStatus: 'IN_PROGRESS',
    summaryCode: !onlyMissing
      ? 'ACTION_REQUIRED'
      : awaiting
        ? 'AWAITING_RESULT'
        : scheduled
          ? 'APPOINTMENT_SCHEDULED'
          : 'ACTION_REQUIRED',
    reasons,
    warnings: [],
  };
}
