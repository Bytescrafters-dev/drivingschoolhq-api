import { currentCoverage, type AssessmentFact } from './medical-coverage.js';
import { medicalProgress } from './medical-progress.js';
import { medicalStageSummary } from './medical-summary.js';

const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const A = { id: 'avc-a', vehicleClassId: 'vc-a', code: 'A' };
const B = { id: 'avc-b', vehicleClassId: 'vc-b', code: 'B' };

const result = (
  id: string,
  issued: string | null,
  outcomes: [typeof A, AssessmentFact['classResults'][number]['outcome']][],
  extra: Partial<AssessmentFact> = {},
): AssessmentFact => ({
  id,
  status: 'RESULT_RECORDED',
  scheduledAt: null,
  assessmentDate: d('2026-08-31'),
  resultRecordedAt: d('2026-09-01'),
  supersedesAssessmentId: null,
  restrictionDetailsPending: false,
  certificateIssuedDate: issued ? d(issued) : null,
  certificateExpiryDate: null,
  classResults: outcomes.map(([c, outcome]) => ({
    applicationVehicleClassId: c.id,
    outcome,
  })),
  restrictions: [],
  ...extra,
});

const stateOf = (classes: (typeof A)[], assessments: AssessmentFact[]) => {
  const coverage = currentCoverage(classes, assessments);
  return {
    assessments,
    coverage,
    progress: medicalProgress(coverage, assessments),
  };
};

describe('medical stage summary', () => {
  it('reports exempt and unconfirmed stages without inventing a result', () => {
    const empty = stateOf([A], []);
    expect(medicalStageSummary(empty, 'EXEMPT', 6).summaryCode).toBe(
      'NOT_REQUIRED',
    );
    expect(medicalStageSummary(empty, 'CONDITIONAL', 6).summaryCode).toBe(
      'PENDING_CONFIRMATION',
    );
    expect(medicalStageSummary(empty, 'REQUIRED', 6)).toMatchObject({
      summaryCode: 'NO_ASSESSMENT',
      requiredClassCount: 1,
      coveredClassCount: 0,
      uncoveredClassCodes: ['A'],
      certificateTiming: null,
    });
  });

  it('gives an indicative latest date from the configured months (calendar)', () => {
    const summary = medicalStageSummary(
      stateOf([A], [result('x', '2026-08-31', [[A, 'FIT']])]),
      'REQUIRED',
      6,
    );
    expect(summary.certificateTiming).toEqual({
      issuedDate: d('2026-08-31'),
      indicativeLatestSubmissionDate: d('2027-02-28'),
      recordedExpiryDate: null,
    });
    expect(
      medicalStageSummary(
        stateOf([A], [result('x', null, [[A, 'FIT']])]),
        'REQUIRED',
        6,
      ).certificateTiming,
    ).toEqual({
      issuedDate: null,
      indicativeLatestSubmissionDate: null,
      recordedExpiryDate: null,
    });
  });

  it('flags restrictions, further assessment and authority approval', () => {
    const summary = medicalStageSummary(
      stateOf(
        [A, B],
        [
          result(
            'x',
            '2026-08-31',
            [
              [A, 'FIT_WITH_RESTRICTIONS'],
              [B, 'FURTHER_ASSESSMENT_REQUIRED'],
            ],
            {
              restrictions: [
                {
                  id: 'r',
                  applicationVehicleClassId: null,
                  restrictionType: 'FURTHER_AUTHORITY_APPROVAL_REQUIRED',
                },
              ],
            },
          ),
        ],
      ),
      'REQUIRED',
      null,
    );
    expect(summary).toMatchObject({
      summaryCode: 'ACTION_REQUIRED',
      hasEffectiveRestrictions: true,
      requiresFurtherAssessment: true,
      hasUnresolvedAuthorityRequirement: true,
      certificateTiming: { indicativeLatestSubmissionDate: null },
    });
  });
});
