import { toIsoDate } from '../../common/time/calendar-date.js';
import type { MedicalStageSummary } from './domain/medical-summary.js';
import type { AssessmentView } from './interfaces/medical-assessment.repository.js';
import type { MedicalOverview } from './medical-assessments.service.js';

const date = (value: Date | null) => (value ? toIsoDate(value) : null);

/** Newest first: by assessment date, else appointment, else creation. */
function sortKey(a: AssessmentView): number {
  return (a.assessmentDate ?? a.scheduledAt ?? a.createdAt).getTime();
}

/**
 * The medical position (derived from the records) and every assessment with
 * its class results, restrictions and history. Staff with
 * MEDICAL_ASSESSMENTS_VIEW only.
 */
/** The compact summary (stage list, collapsed accordion). */
export function toMedicalSummaryResponse(summary: MedicalStageSummary) {
  const timing = summary.certificateTiming;
  return {
    ...summary,
    certificateTiming: timing
      ? {
          issuedDate: date(timing.issuedDate),
          indicativeLatestSubmissionDate: date(
            timing.indicativeLatestSubmissionDate,
          ),
          recordedExpiryDate: date(timing.recordedExpiryDate),
        }
      : null,
  };
}

/**
 * The summary for staff without MEDICAL_ASSESSMENTS_VIEW (instructors,
 * accountants): progress and operational flags only, no per-class outcomes,
 * reasons or certificate details.
 */
export function toRestrictedMedicalSummaryResponse(
  summary: MedicalStageSummary,
) {
  return {
    applicability: summary.applicability,
    summaryCode: summary.summaryCode,
    progressStatus: summary.progressStatus,
    requiredClassCount: summary.requiredClassCount,
    coveredClassCount: summary.coveredClassCount,
    uncoveredClassCodes: summary.uncoveredClassCodes,
    hasEffectiveRestrictions: summary.hasEffectiveRestrictions,
    nextAppointmentAt: summary.nextAppointmentAt,
    detailsHidden: true as const,
  };
}

export function toMedicalOverviewResponse({
  state,
  summary,
  assessments,
}: MedicalOverview) {
  const restrictionById = new Map(
    assessments.flatMap((a) => a.restrictions.map((r) => [r.id, r] as const)),
  );
  return {
    summary: {
      ...(summary
        ? toMedicalSummaryResponse(summary)
        : {
            applicability: null,
            summaryCode: state.progress.summaryCode,
            progressStatus: state.progress.progressStatus,
            reasons: state.progress.reasons,
            warnings: state.progress.warnings,
          }),
      classes: state.coverage.map((c) => ({
        applicationVehicleClassId: c.applicationVehicleClassId,
        code: c.code,
        conflict: c.conflict,
        current: c.current
          ? {
              assessmentId: c.current.assessmentId,
              outcome: c.current.outcome,
              assessmentDate: date(c.current.assessmentDate),
              certificateIssuedDate: date(c.current.certificateIssuedDate),
              certificateExpiryDate: date(c.current.certificateExpiryDate),
              restrictionDetailsPending: c.current.restrictionDetailsPending,
              restrictions: c.current.restrictions.map((r) => {
                const full = restrictionById.get(r.id)!;
                return {
                  id: r.id,
                  restrictionType: r.restrictionType,
                  appliesTo: r.applicationVehicleClassId ? 'CLASS' : 'ALL',
                  instructions: full.instructions,
                  authorityReference: full.authorityReference,
                };
              }),
            }
          : null,
      })),
    },
    assessments: [...assessments]
      .sort((x, y) => sortKey(y) - sortKey(x) || (y.id < x.id ? -1 : 1))
      .map(toAssessmentResponse),
  };
}

export function toAssessmentResponse(a: AssessmentView) {
  return {
    id: a.id,
    status: a.status,
    appointment: a.scheduledAt
      ? {
          scheduledAt: a.scheduledAt,
          appointmentReference: a.appointmentReference,
        }
      : null,
    provider: a.provider,
    location: a.location,
    assessmentDate: date(a.assessmentDate),
    certificate: {
      number: a.certificateNumber,
      issuedDate: date(a.certificateIssuedDate),
      expiryDate: date(a.certificateExpiryDate),
      file: a.certificateFile
        ? {
            fileId: a.certificateFile.id,
            fileName: a.certificateFile.originalFileName,
            contentType: a.certificateFile.contentType,
            sizeBytes: a.certificateFile.sizeBytes,
          }
        : null,
    },
    classResults: a.classResults.map((r) => ({
      applicationVehicleClassId: r.applicationVehicleClassId,
      code: r.vehicleClass.code,
      name: r.vehicleClass.name,
      classStatus: r.classStatus,
      outcome: r.outcome,
      notes: r.notes,
    })),
    restrictions: a.restrictions.map((r) => ({
      id: r.id,
      applicationVehicleClassId: r.applicationVehicleClassId,
      restrictionType: r.restrictionType,
      instructions: r.instructions,
      authorityReference: r.authorityReference,
    })),
    restrictionDetailsPending: a.restrictionDetailsPending,
    notes: a.notes,
    correction: a.supersedesAssessmentId
      ? {
          supersedesAssessmentId: a.supersedesAssessmentId,
          reason: a.correctionReason,
        }
      : null,
    supersededByAssessmentId: a.supersededByAssessmentId,
    createdBy: a.createdBy,
    createdAt: a.createdAt,
    result: a.resultRecordedAt
      ? { recordedAt: a.resultRecordedAt, recordedBy: a.resultRecordedBy }
      : null,
    cancellation: a.cancelledAt
      ? {
          at: a.cancelledAt,
          by: a.cancelledBy,
          reason: a.cancellationReason,
        }
      : null,
    history: a.events,
  };
}
