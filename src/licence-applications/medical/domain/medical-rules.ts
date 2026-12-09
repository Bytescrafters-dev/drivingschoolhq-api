import { AppError } from '../../../common/errors/app-error.js';
import type {
  ApplicationVehicleClassStatus,
  MedicalAssessmentStatus,
  MedicalOutcome,
  MedicalRestrictionType,
} from '../../../generated/prisma/enums.js';

/** Allowed status changes (central; the DB freezes final records too). */
export const MEDICAL_TRANSITIONS = {
  edit: ['SCHEDULED', 'PENDING_RESULT'],
  markAttended: ['SCHEDULED'],
  recordResult: ['SCHEDULED', 'PENDING_RESULT'],
  cancel: ['SCHEDULED', 'PENDING_RESULT'],
  correct: ['RESULT_RECORDED'],
} as const satisfies Record<string, readonly MedicalAssessmentStatus[]>;

export type MedicalAction = keyof typeof MEDICAL_TRANSITIONS;

const ACTION_ERRORS: Record<MedicalAction, [string, string]> = {
  edit: [
    'MEDICAL_ASSESSMENT_NOT_EDITABLE',
    'Only an appointment or an assessment awaiting its result can be changed',
  ],
  markAttended: [
    'MEDICAL_ASSESSMENT_NOT_SCHEDULED',
    'Only a scheduled appointment can be marked attended',
  ],
  recordResult: [
    'MEDICAL_RESULT_ALREADY_FINAL',
    'This assessment already has a result or was cancelled',
  ],
  cancel: [
    'MEDICAL_ASSESSMENT_NOT_CANCELLABLE',
    'A recorded result cannot be cancelled; record a correction instead',
  ],
  correct: [
    'MEDICAL_RESULT_NOT_RECORDED',
    'Only a recorded result can be corrected',
  ],
};

export function assertMedicalTransition(
  status: MedicalAssessmentStatus,
  action: MedicalAction,
): void {
  const allowed: readonly MedicalAssessmentStatus[] =
    MEDICAL_TRANSITIONS[action];
  if (!allowed.includes(status)) {
    const [code, message] = ACTION_ERRORS[action];
    throw new AppError('CONFLICT', code, message, { status });
  }
}

export interface ClassResultInput {
  applicationVehicleClassId: string;
  outcome: MedicalOutcome;
  notes: string | null;
}

export interface RestrictionInput {
  applicationVehicleClassId: string | null;
  restrictionType: MedicalRestrictionType;
  instructions: string | null;
  authorityReference: string | null;
}

export interface ResultFacts {
  assessmentDate: Date;
  certificateIssuedDate: Date | null;
  certificateExpiryDate: Date | null;
  classResults: ClassResultInput[];
  restrictions: RestrictionInput[];
  restrictionDetailsPending: boolean;
}

/**
 * Checks a reported result before it is stored: dates, class ownership and
 * restriction consistency. Missing certificate details are allowed
 * (incomplete is not invalid).
 */
export function validateResult(
  input: ResultFacts,
  applicationClasses: { id: string; status: ApplicationVehicleClassStatus }[],
  today: Date,
): void {
  if (input.assessmentDate > today) {
    bad(
      'MEDICAL_ASSESSMENT_DATE_IN_FUTURE',
      'The assessment date cannot be in the future',
    );
  }
  if (input.certificateIssuedDate && input.certificateIssuedDate > today) {
    bad(
      'CERTIFICATE_ISSUE_DATE_IN_FUTURE',
      'The certificate issue date cannot be in the future',
    );
  }
  if (
    input.certificateIssuedDate &&
    input.certificateExpiryDate &&
    input.certificateExpiryDate < input.certificateIssuedDate
  ) {
    bad(
      'CERTIFICATE_DATES_INVALID',
      'The certificate expiry date cannot be before its issue date',
    );
  }

  const seen = new Set<string>();
  for (const result of input.classResults) {
    if (seen.has(result.applicationVehicleClassId)) {
      bad('DUPLICATE_VEHICLE_CLASS', 'Each class can be listed once');
    }
    seen.add(result.applicationVehicleClassId);
    const cls = applicationClasses.find(
      (c) => c.id === result.applicationVehicleClassId,
    );
    if (!cls) {
      throw new AppError(
        'NOT_FOUND',
        'APPLICATION_VEHICLE_CLASS_NOT_FOUND',
        'That class is not on this application',
      );
    }
    if (cls.status === 'WITHDRAWN') {
      throw new AppError(
        'CONFLICT',
        'VEHICLE_CLASS_NOT_ACTIVE',
        'Results can only be recorded for classes still on the application',
      );
    }
  }

  const outcomeOf = new Map(
    input.classResults.map((r) => [r.applicationVehicleClassId, r.outcome]),
  );
  const restricted = input.classResults.filter(
    (r) => r.outcome === 'FIT_WITH_RESTRICTIONS',
  );
  const restrictionKeys = new Set<string>();
  for (const r of input.restrictions) {
    const key = `${r.applicationVehicleClassId ?? '*'}:${r.restrictionType}`;
    if (restrictionKeys.has(key)) {
      bad('DUPLICATE_MEDICAL_RESTRICTION', 'A restriction is listed twice');
    }
    restrictionKeys.add(key);
    if (r.restrictionType === 'OTHER' && !r.instructions) {
      bad(
        'MEDICAL_RESTRICTION_INSTRUCTIONS_REQUIRED',
        'Describe the restriction ("Other" needs instructions)',
      );
    }
    if (r.applicationVehicleClassId !== null) {
      const outcome = outcomeOf.get(r.applicationVehicleClassId);
      if (outcome === undefined) {
        bad(
          'MEDICAL_RESTRICTION_CLASS_NOT_COVERED',
          'A class-specific restriction must name a class this assessment covers',
        );
      }
      if (outcome !== 'FIT_WITH_RESTRICTIONS') {
        bad(
          'MEDICAL_RESTRICTION_OUTCOME_MISMATCH',
          'Restrictions apply to classes reported fit with restrictions',
        );
      }
    } else if (restricted.length === 0) {
      bad(
        'MEDICAL_RESTRICTION_OUTCOME_MISMATCH',
        'Restrictions apply to classes reported fit with restrictions',
      );
    }
  }
  if (input.restrictionDetailsPending && restricted.length === 0) {
    bad(
      'MEDICAL_RESTRICTION_OUTCOME_MISMATCH',
      'Pending restriction details apply only to classes reported fit with restrictions',
    );
  }
  if (!input.restrictionDetailsPending) {
    const missing = restricted.filter(
      (r) =>
        !input.restrictions.some(
          (x) =>
            x.applicationVehicleClassId === null ||
            x.applicationVehicleClassId === r.applicationVehicleClassId,
        ),
    );
    if (missing.length > 0) {
      bad(
        'MEDICAL_RESTRICTIONS_REQUIRED',
        'Add the reported restrictions, or mark the details as pending',
      );
    }
  }
}

function bad(code: string, message: string): never {
  throw new AppError('BAD_REQUEST', code, message);
}

export function alreadyCorrected(): AppError {
  return new AppError(
    'CONFLICT',
    'MEDICAL_RESULT_ALREADY_CORRECTED',
    'This result was already corrected; correct the newer record instead',
  );
}
