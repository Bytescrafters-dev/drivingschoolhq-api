import { expectAppError } from '../../../../test/support/fakes.js';
import {
  assertMedicalTransition,
  type ResultFacts,
  validateResult,
} from './medical-rules.js';

const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const today = d('2026-12-09');
const classes = [
  { id: 'a', status: 'ACTIVE' as const },
  { id: 'b', status: 'ACTIVE' as const },
  { id: 'w', status: 'WITHDRAWN' as const },
];
const base: ResultFacts = {
  assessmentDate: d('2026-12-08'),
  certificateIssuedDate: d('2026-12-08'),
  certificateExpiryDate: null,
  classResults: [
    { applicationVehicleClassId: 'a', outcome: 'FIT', notes: null },
  ],
  restrictions: [],
  restrictionDetailsPending: false,
};
const check = (patch: Partial<ResultFacts>) => () =>
  validateResult({ ...base, ...patch }, classes, today);
const restricted = (id: string) => ({
  applicationVehicleClassId: id,
  outcome: 'FIT_WITH_RESTRICTIONS' as const,
  notes: null,
});
const restriction = (
  classId: string | null,
  type: 'OTHER' | 'CORRECTIVE_LENSES_REQUIRED' = 'CORRECTIVE_LENSES_REQUIRED',
  instructions: string | null = null,
) => ({
  applicationVehicleClassId: classId,
  restrictionType: type,
  instructions,
  authorityReference: null,
});

async function rejects(fn: () => void, code: string) {
  await expectAppError(Promise.resolve().then(fn), code);
}

describe('medical result validation', () => {
  it('accepts a result without certificate details (incomplete is not invalid)', () => {
    expect(
      check({ certificateIssuedDate: null, certificateExpiryDate: null }),
    ).not.toThrow();
  });

  it('rejects impossible dates', async () => {
    await rejects(
      check({ assessmentDate: d('2026-12-10') }),
      'MEDICAL_ASSESSMENT_DATE_IN_FUTURE',
    );
    await rejects(
      check({ certificateIssuedDate: d('2026-12-10') }),
      'CERTIFICATE_ISSUE_DATE_IN_FUTURE',
    );
    await rejects(
      check({ certificateExpiryDate: d('2026-12-01') }),
      'CERTIFICATE_DATES_INVALID',
    );
  });

  it('rejects duplicate, foreign and withdrawn classes', async () => {
    await rejects(
      check({ classResults: [base.classResults[0]!, base.classResults[0]!] }),
      'DUPLICATE_VEHICLE_CLASS',
    );
    await rejects(
      check({
        classResults: [
          { applicationVehicleClassId: 'x', outcome: 'FIT', notes: null },
        ],
      }),
      'APPLICATION_VEHICLE_CLASS_NOT_FOUND',
    );
    await rejects(
      check({
        classResults: [
          { applicationVehicleClassId: 'w', outcome: 'FIT', notes: null },
        ],
      }),
      'VEHICLE_CLASS_NOT_ACTIVE',
    );
  });

  it('keeps restrictions consistent with the outcomes', async () => {
    await rejects(
      check({ classResults: [restricted('a')] }),
      'MEDICAL_RESTRICTIONS_REQUIRED',
    );
    expect(
      check({
        classResults: [restricted('a')],
        restrictionDetailsPending: true,
      }),
    ).not.toThrow();
    expect(
      check({
        classResults: [restricted('a')],
        restrictions: [restriction(null)],
      }),
    ).not.toThrow();
    await rejects(
      check({
        classResults: [restricted('a')],
        restrictions: [restriction('b')],
      }),
      'MEDICAL_RESTRICTION_CLASS_NOT_COVERED',
    );
    await rejects(
      check({ restrictions: [restriction('a')] }),
      'MEDICAL_RESTRICTION_OUTCOME_MISMATCH',
    );
    await rejects(
      check({ restrictions: [restriction(null)] }),
      'MEDICAL_RESTRICTION_OUTCOME_MISMATCH',
    );
    await rejects(
      check({ restrictionDetailsPending: true }),
      'MEDICAL_RESTRICTION_OUTCOME_MISMATCH',
    );
    await rejects(
      check({
        classResults: [restricted('a')],
        restrictions: [restriction('a', 'OTHER')],
      }),
      'MEDICAL_RESTRICTION_INSTRUCTIONS_REQUIRED',
    );
    await rejects(
      check({
        classResults: [restricted('a')],
        restrictions: [restriction('a'), restriction('a')],
      }),
      'DUPLICATE_MEDICAL_RESTRICTION',
    );
  });
});

describe('medical transitions', () => {
  it('allows only the defined status changes', async () => {
    expect(() =>
      assertMedicalTransition('SCHEDULED', 'markAttended'),
    ).not.toThrow();
    await rejects(
      () => assertMedicalTransition('PENDING_RESULT', 'markAttended'),
      'MEDICAL_ASSESSMENT_NOT_SCHEDULED',
    );
    await rejects(
      () => assertMedicalTransition('RESULT_RECORDED', 'cancel'),
      'MEDICAL_ASSESSMENT_NOT_CANCELLABLE',
    );
    await rejects(
      () => assertMedicalTransition('RESULT_RECORDED', 'edit'),
      'MEDICAL_ASSESSMENT_NOT_EDITABLE',
    );
    await rejects(
      () => assertMedicalTransition('CANCELLED', 'recordResult'),
      'MEDICAL_RESULT_ALREADY_FINAL',
    );
    await rejects(
      () => assertMedicalTransition('SCHEDULED', 'correct'),
      'MEDICAL_RESULT_NOT_RECORDED',
    );
  });
});
