import { addCalendarMonths } from '../../../common/time/calendar-date.js';
import type { StageApplicability } from '../../../generated/prisma/enums.js';
import type { AssessmentFact, ClassCoverage } from './medical-coverage.js';
import type {
  MedicalProgress,
  MedicalSummaryCode,
} from './medical-progress.js';

/**
 * The compact medical summary for the stage list / collapsed accordion:
 * progress, why it isn't done, and timing hints. No notes, instructions,
 * certificate numbers or history.
 */
export interface MedicalStageSummary {
  applicability: StageApplicability;
  summaryCode: MedicalSummaryCode | 'NOT_REQUIRED' | 'PENDING_CONFIRMATION';
  progressStatus: MedicalProgress['progressStatus'];
  reasons: MedicalProgress['reasons'];
  warnings: MedicalProgress['warnings'];
  requiredClassCount: number;
  coveredClassCount: number;
  uncoveredClassCodes: string[];
  hasEffectiveRestrictions: boolean;
  requiresFurtherAssessment: boolean;
  hasUnresolvedAuthorityRequirement: boolean;
  nextAppointmentAt: Date | null;
  certificateTiming: {
    /** Oldest issue date among the current results. */
    issuedDate: Date | null;
    /** Guidance from the pinned certificate-age guideline, not an expiry. */
    indicativeLatestSubmissionDate: Date | null;
    /** Only an expiry the authority recorded. */
    recordedExpiryDate: Date | null;
  } | null;
}

export function medicalStageSummary(
  state: {
    assessments: AssessmentFact[];
    coverage: ClassCoverage[];
    progress: MedicalProgress;
  },
  applicability: StageApplicability,
  /** Months of the pinned MAXIMUM_MEDICAL_CERTIFICATE_AGE guideline. */
  certificateAgeMonths: number | null,
): MedicalStageSummary {
  const { coverage, progress } = state;
  const current = coverage.flatMap((c) => (c.current ? [c.current] : []));
  const issued = earliest(current.map((c) => c.certificateIssuedDate));
  const expiry = earliest(current.map((c) => c.certificateExpiryDate));
  return {
    applicability,
    summaryCode:
      applicability === 'EXEMPT'
        ? 'NOT_REQUIRED'
        : applicability === 'CONDITIONAL'
          ? 'PENDING_CONFIRMATION'
          : progress.summaryCode,
    progressStatus: progress.progressStatus,
    reasons: progress.reasons,
    warnings: progress.warnings,
    requiredClassCount: coverage.length,
    coveredClassCount: current.length,
    uncoveredClassCodes: coverage.filter((c) => !c.current).map((c) => c.code),
    hasEffectiveRestrictions: current.some((c) => c.restrictions.length > 0),
    requiresFurtherAssessment: current.some(
      (c) => c.outcome === 'FURTHER_ASSESSMENT_REQUIRED',
    ),
    hasUnresolvedAuthorityRequirement: progress.reasons.some(
      (r) => r.code === 'AUTHORITY_APPROVAL_PENDING',
    ),
    nextAppointmentAt:
      state.assessments
        .filter((a) => a.status === 'SCHEDULED' && a.scheduledAt)
        .map((a) => a.scheduledAt!)
        .sort((x, y) => x.getTime() - y.getTime())[0] ?? null,
    certificateTiming:
      current.length === 0
        ? null
        : {
            issuedDate: issued,
            indicativeLatestSubmissionDate:
              issued && certificateAgeMonths !== null
                ? addCalendarMonths(issued, certificateAgeMonths)
                : null,
            recordedExpiryDate: expiry,
          },
  };
}

function earliest(dates: (Date | null)[]): Date | null {
  const known = dates.filter((d): d is Date => d !== null);
  return known.length === 0
    ? null
    : new Date(Math.min(...known.map((d) => d.getTime())));
}
