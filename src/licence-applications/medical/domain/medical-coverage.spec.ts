import {
  type AssessmentFact,
  currentCoverage,
  type ActiveClass,
} from './medical-coverage.js';
import { medicalProgress } from './medical-progress.js';

const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const A: ActiveClass = { id: 'avc-a', vehicleClassId: 'vc-a', code: 'A' };
const B: ActiveClass = { id: 'avc-b', vehicleClassId: 'vc-b', code: 'B' };
const C: ActiveClass = { id: 'avc-c', vehicleClassId: 'vc-c', code: 'C' };

let seq = 0;
function recorded(
  date: string,
  results: [ActiveClass, AssessmentFact['classResults'][number]['outcome']][],
  extra: Partial<AssessmentFact> = {},
): AssessmentFact {
  seq += 1;
  return {
    id: `as-${String(seq).padStart(3, '0')}`,
    status: 'RESULT_RECORDED',
    scheduledAt: null,
    assessmentDate: d(date),
    resultRecordedAt: new Date(Date.UTC(2026, 11, 1, 0, seq)),
    supersedesAssessmentId: null,
    restrictionDetailsPending: false,
    certificateIssuedDate: d(date),
    certificateExpiryDate: null,
    classResults: results.map(([c, outcome]) => ({
      applicationVehicleClassId: c.id,
      outcome,
    })),
    restrictions: [],
    ...extra,
  };
}

function open(status: 'SCHEDULED' | 'PENDING_RESULT'): AssessmentFact {
  seq += 1;
  return {
    id: `as-${String(seq).padStart(3, '0')}`,
    status,
    scheduledAt: new Date(),
    assessmentDate: null,
    resultRecordedAt: null,
    supersedesAssessmentId: null,
    restrictionDetailsPending: false,
    certificateIssuedDate: null,
    certificateExpiryDate: null,
    classResults: [],
    restrictions: [],
  };
}

const outcomes = (coverage: ReturnType<typeof currentCoverage>) =>
  Object.fromEntries(coverage.map((c) => [c.code, c.current?.outcome ?? null]));

describe('current medical coverage', () => {
  it('keeps classes independent: a later assessment of B leaves A in place', () => {
    const first = recorded('2026-11-01', [
      [A, 'FIT'],
      [B, 'FURTHER_ASSESSMENT_REQUIRED'],
    ]);
    const second = recorded('2026-11-20', [[B, 'FIT']]);
    const coverage = currentCoverage([A, B], [first, second]);
    expect(outcomes(coverage)).toEqual({ A: 'FIT', B: 'FIT' });
    expect(coverage[0]!.current!.assessmentId).toBe(first.id);
  });

  it('lets a newer adverse result win over an older favourable one', () => {
    const coverage = currentCoverage(
      [A],
      [
        recorded('2026-10-01', [[A, 'FIT']]),
        recorded('2026-11-01', [[A, 'NOT_FIT']]),
      ],
    );
    expect(outcomes(coverage)).toEqual({ A: 'NOT_FIT' });
  });

  it('orders by assessment date, not by when it was entered (backdated records)', () => {
    const newer = recorded('2026-11-15', [[A, 'NOT_FIT']]);
    const backdated = recorded('2026-10-01', [[A, 'FIT']]); // entered later
    expect(outcomes(currentCoverage([A], [newer, backdated]))).toEqual({
      A: 'NOT_FIT',
    });
  });

  it('flags different outcomes on the same date as a conflict', () => {
    const all = [
      recorded('2026-11-01', [[A, 'FIT']]),
      recorded('2026-11-01', [[A, 'NOT_FIT']]),
    ];
    const coverage = currentCoverage([A], all);
    expect(coverage[0]!.conflict).toBe(true);
    expect(medicalProgress(coverage, all).reasons[0]!.code).toBe(
      'CONFLICTING_RESULTS',
    );
  });

  it('ignores superseded results and lists only active classes', () => {
    const wrong = recorded('2026-11-01', [[A, 'NOT_FIT']]);
    const fixed = recorded('2026-11-01', [[A, 'FIT']], {
      supersedesAssessmentId: wrong.id,
    });
    const coverage = currentCoverage([A], [wrong, fixed]);
    expect(outcomes(coverage)).toEqual({ A: 'FIT' });
    expect(coverage[0]!.conflict).toBe(false);
  });

  it("never revives a re-added class's earlier result", () => {
    const before = recorded('2026-11-01', [[A, 'FIT']]); // recorded 2026-12-01
    const readded = { ...A, activeSince: new Date(Date.UTC(2026, 11, 2)) };
    expect(outcomes(currentCoverage([readded], [before]))).toEqual({ A: null });
  });

  it('leaves an unassessed class uncovered (not NOT_FIT)', () => {
    const coverage = currentCoverage(
      [A, B],
      [recorded('2026-11-01', [[A, 'FIT']])],
    );
    expect(outcomes(coverage)).toEqual({ A: 'FIT', B: null });
  });

  it('applies class-specific and general restrictions of the selected assessment', () => {
    const a = recorded(
      '2026-11-01',
      [
        [A, 'FIT_WITH_RESTRICTIONS'],
        [B, 'FIT_WITH_RESTRICTIONS'],
      ],
      {
        restrictions: [
          {
            id: 'r1',
            applicationVehicleClassId: null,
            restrictionType: 'CORRECTIVE_LENSES_REQUIRED',
          },
          {
            id: 'r2',
            applicationVehicleClassId: B.id,
            restrictionType: 'AUTOMATIC_TRANSMISSION_ONLY',
          },
        ],
      },
    );
    const coverage = currentCoverage([A, B], [a]);
    expect(coverage[0]!.current!.restrictions.map((r) => r.id)).toEqual(['r1']);
    expect(coverage[1]!.current!.restrictions.map((r) => r.id)).toEqual([
      'r1',
      'r2',
    ]);
  });
});

describe('medical stage progress', () => {
  it('is pending with no assessment, ignoring cancelled ones', () => {
    const cancelled = { ...open('SCHEDULED'), status: 'CANCELLED' as const };
    expect(
      medicalProgress(currentCoverage([A], [cancelled]), [cancelled]),
    ).toMatchObject({
      progressStatus: 'PENDING',
      summaryCode: 'NO_ASSESSMENT',
    });
  });

  it('shows an appointment, then the wait for its result', () => {
    const appointment = open('SCHEDULED');
    expect(
      medicalProgress(currentCoverage([A], [appointment]), [appointment]),
    ).toMatchObject({
      progressStatus: 'IN_PROGRESS',
      summaryCode: 'APPOINTMENT_SCHEDULED',
    });
    const waiting = open('PENDING_RESULT');
    expect(
      medicalProgress(currentCoverage([A], [waiting]), [waiting]).summaryCode,
    ).toBe('AWAITING_RESULT');
  });

  it('completes when every active class is fit, with restrictions settled', () => {
    const all = [
      recorded(
        '2026-11-01',
        [
          [A, 'FIT'],
          [B, 'FIT_WITH_RESTRICTIONS'],
        ],
        {
          restrictions: [
            {
              id: 'r',
              applicationVehicleClassId: B.id,
              restrictionType: 'CORRECTIVE_LENSES_REQUIRED',
            },
          ],
        },
      ),
    ];
    expect(medicalProgress(currentCoverage([A, B], all), all)).toEqual({
      progressStatus: 'COMPLETED',
      summaryCode: 'COMPLETED',
      reasons: [],
      warnings: [],
    });
  });

  it('keeps completion during a reassessment, with a warning', () => {
    const all = [recorded('2026-11-01', [[A, 'FIT']]), open('SCHEDULED')];
    expect(medicalProgress(currentCoverage([A], all), all)).toMatchObject({
      progressStatus: 'COMPLETED',
      warnings: ['REASSESSMENT_SCHEDULED'],
    });
  });

  it('becomes complete once the unfit class is withdrawn (it stops counting)', () => {
    const all = [
      recorded('2026-11-01', [
        [A, 'FIT'],
        [B, 'FIT'],
        [C, 'NOT_FIT'],
      ]),
    ];
    const before = medicalProgress(currentCoverage([A, B, C], all), all);
    expect(before).toMatchObject({
      progressStatus: 'IN_PROGRESS',
      summaryCode: 'ACTION_REQUIRED',
      reasons: [{ code: 'NOT_FIT_REPORTED', classCodes: ['C'] }],
    });
    expect(
      medicalProgress(currentCoverage([A, B], all), all).progressStatus,
    ).toBe('COMPLETED');
  });

  it('never completes on pending details, authority approval, unknown or missing classes', () => {
    const pending = recorded('2026-11-01', [[A, 'FIT_WITH_RESTRICTIONS']], {
      restrictionDetailsPending: true,
    });
    const approval = recorded('2026-11-02', [[B, 'FIT_WITH_RESTRICTIONS']], {
      restrictions: [
        {
          id: 'x',
          applicationVehicleClassId: null,
          restrictionType: 'FURTHER_AUTHORITY_APPROVAL_REQUIRED',
        },
      ],
    });
    const unknown = recorded('2026-11-03', [[C, 'UNKNOWN']]);
    const D: ActiveClass = { id: 'avc-d', vehicleClassId: 'vc-d', code: 'D' };
    const all = [pending, approval, unknown];
    const progress = medicalProgress(currentCoverage([A, B, C, D], all), all);
    expect(progress.progressStatus).toBe('IN_PROGRESS');
    expect(progress.reasons).toEqual([
      { code: 'OUTCOME_UNKNOWN', classCodes: ['C'] },
      { code: 'AUTHORITY_APPROVAL_PENDING', classCodes: ['B'] },
      { code: 'RESTRICTIONS_PENDING', classCodes: ['A'] },
      { code: 'CLASS_NOT_COVERED', classCodes: ['D'] },
    ]);
  });

  it('reports a newly added class as not covered', () => {
    const all = [recorded('2026-11-01', [[A, 'FIT']])];
    expect(medicalProgress(currentCoverage([A, B], all), all)).toMatchObject({
      summaryCode: 'ACTION_REQUIRED',
      reasons: [{ code: 'CLASS_NOT_COVERED', classCodes: ['B'] }],
    });
  });
});
