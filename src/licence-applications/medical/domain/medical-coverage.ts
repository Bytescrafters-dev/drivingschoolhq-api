import type {
  MedicalAssessmentStatus,
  MedicalOutcome,
  MedicalRestrictionType,
} from '../../../generated/prisma/enums.js';

/**
 * Which recorded medical result currently applies to each requested class
 * (Chunk 10). Pure and deterministic; nothing here is a medical decision.
 *
 * Policy:
 * - Candidates for a class: its class results in RESULT_RECORDED assessments
 *   that no correction supersedes.
 * - The latest assessmentDate wins; ties go to the later resultRecordedAt,
 *   then the larger id. Insertion order alone never decides, so a backdated
 *   record doesn't win just by being entered later.
 * - Classes are independent: an assessment covering only C leaves C1's result
 *   in place; a newer adverse result for a class always beats an older
 *   favourable one.
 * - Two candidates on the same latest date with different outcomes are a
 *   conflict: the first is shown, but flagged for review.
 * - Only active classes are listed; withdrawn classes keep their history but
 *   never count.
 * - A class added (or re-added) by an amendment only counts results recorded
 *   after that: a re-added class never revives the result it had before it
 *   was withdrawn.
 */

export interface RestrictionFact {
  id: string;
  applicationVehicleClassId: string | null;
  restrictionType: MedicalRestrictionType;
}

export interface AssessmentFact {
  id: string;
  status: MedicalAssessmentStatus;
  scheduledAt: Date | null;
  assessmentDate: Date | null;
  resultRecordedAt: Date | null;
  supersedesAssessmentId: string | null;
  restrictionDetailsPending: boolean;
  certificateIssuedDate: Date | null;
  certificateExpiryDate: Date | null;
  classResults: {
    applicationVehicleClassId: string;
    outcome: MedicalOutcome;
  }[];
  restrictions: RestrictionFact[];
}

export interface ActiveClass {
  /** ApplicationVehicleClass id. */
  id: string;
  vehicleClassId: string;
  code: string;
  /** Last added by an amendment at; results recorded before don't count. */
  activeSince?: Date | null;
}

export interface CurrentResult {
  assessmentId: string;
  outcome: MedicalOutcome;
  assessmentDate: Date;
  certificateIssuedDate: Date | null;
  certificateExpiryDate: Date | null;
  /** Class-specific plus the assessment's general restrictions. */
  restrictions: RestrictionFact[];
  /** FIT_WITH_RESTRICTIONS reported with the details still to come. */
  restrictionDetailsPending: boolean;
}

export interface ClassCoverage {
  applicationVehicleClassId: string;
  vehicleClassId: string;
  code: string;
  /** null: no recorded result covers this class (not the same as NOT_FIT). */
  current: CurrentResult | null;
  conflict: boolean;
}

/** Assessments that a correction replaced. */
export function supersededIds(assessments: AssessmentFact[]): Set<string> {
  return new Set(
    assessments
      .map((a) => a.supersedesAssessmentId)
      .filter((id): id is string => id !== null),
  );
}

export function currentCoverage(
  classes: ActiveClass[],
  assessments: AssessmentFact[],
): ClassCoverage[] {
  const superseded = supersededIds(assessments);
  const recorded = assessments.filter(
    (a) => a.status === 'RESULT_RECORDED' && !superseded.has(a.id),
  );
  return classes.map((cls) => {
    const since = cls.activeSince ?? null;
    const candidates = recorded
      .filter((a) => !since || (a.resultRecordedAt ?? since) >= since)
      .flatMap((a) => {
        const result = a.classResults.find(
          (r) => r.applicationVehicleClassId === cls.id,
        );
        return result ? [{ assessment: a, outcome: result.outcome }] : [];
      })
      .sort((x, y) => compareNewestFirst(x.assessment, y.assessment));
    const [top, next] = candidates;
    if (!top) {
      return { ...ids(cls), current: null, conflict: false };
    }
    const a = top.assessment;
    return {
      ...ids(cls),
      current: {
        assessmentId: a.id,
        outcome: top.outcome,
        assessmentDate: a.assessmentDate!,
        certificateIssuedDate: a.certificateIssuedDate,
        certificateExpiryDate: a.certificateExpiryDate,
        restrictions: a.restrictions.filter(
          (r) =>
            r.applicationVehicleClassId === null ||
            r.applicationVehicleClassId === cls.id,
        ),
        restrictionDetailsPending:
          a.restrictionDetailsPending &&
          top.outcome === 'FIT_WITH_RESTRICTIONS',
      },
      conflict:
        next !== undefined &&
        sameDay(next.assessment.assessmentDate!, a.assessmentDate!) &&
        next.outcome !== top.outcome,
    };
  });
}

function ids(cls: ActiveClass) {
  return {
    applicationVehicleClassId: cls.id,
    vehicleClassId: cls.vehicleClassId,
    code: cls.code,
  };
}

function compareNewestFirst(x: AssessmentFact, y: AssessmentFact): number {
  return (
    y.assessmentDate!.getTime() - x.assessmentDate!.getTime() ||
    (y.resultRecordedAt?.getTime() ?? 0) -
      (x.resultRecordedAt?.getTime() ?? 0) ||
    (y.id < x.id ? -1 : y.id > x.id ? 1 : 0)
  );
}

function sameDay(a: Date, b: Date): boolean {
  return a.getTime() === b.getTime();
}
