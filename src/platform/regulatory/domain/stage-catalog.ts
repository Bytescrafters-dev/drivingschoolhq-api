import {
  ApplicationStageType,
  StageApplicability,
} from '../../../generated/prisma/enums.js';

/** Where a stage's progress lives on an application. */
export type StageScope = 'APPLICATION' | 'VEHICLE_CLASS';

const OFFICIAL: readonly StageApplicability[] = [
  StageApplicability.REQUIRED,
  StageApplicability.EXEMPT,
  StageApplicability.CONDITIONAL,
];

/**
 * The software's supported stages: their fixed scope and the applicabilities
 * a version may give them. Official steps (medical, tests, permit, issuance)
 * are never OPTIONAL: an official requirement can't be left to the school.
 * OPTIONAL is for school activities (training). Practical training and tests
 * are per requested vehicle class, everything else is shared.
 */
export const STAGE_CATALOG: Readonly<
  Record<
    ApplicationStageType,
    {
      scope: StageScope;
      label: string;
      kind: 'OFFICIAL' | 'SCHOOL_ACTIVITY';
      applicabilities: readonly StageApplicability[];
    }
  >
> = {
  [ApplicationStageType.MEDICAL_ASSESSMENT]: {
    scope: 'APPLICATION',
    label: 'Medical assessment',
    kind: 'OFFICIAL',
    applicabilities: OFFICIAL,
  },
  [ApplicationStageType.THEORY_TRAINING]: {
    scope: 'APPLICATION',
    label: 'Written test training',
    kind: 'SCHOOL_ACTIVITY',
    // CONDITIONAL only to follow a conditional written test.
    applicabilities: [
      StageApplicability.REQUIRED,
      StageApplicability.OPTIONAL,
      StageApplicability.EXEMPT,
      StageApplicability.CONDITIONAL,
    ],
  },
  [ApplicationStageType.WRITTEN_TEST]: {
    scope: 'APPLICATION',
    label: 'Written test',
    kind: 'OFFICIAL',
    applicabilities: OFFICIAL,
  },
  [ApplicationStageType.LEARNER_PERMIT]: {
    scope: 'APPLICATION',
    label: 'Learner permit',
    kind: 'OFFICIAL',
    applicabilities: OFFICIAL,
  },
  [ApplicationStageType.PRACTICAL_TRAINING]: {
    scope: 'VEHICLE_CLASS',
    label: 'Practical training',
    kind: 'SCHOOL_ACTIVITY',
    applicabilities: [
      StageApplicability.REQUIRED,
      StageApplicability.OPTIONAL,
      StageApplicability.EXEMPT,
    ],
  },
  [ApplicationStageType.PRACTICAL_TEST]: {
    scope: 'VEHICLE_CLASS',
    label: 'Practical test',
    kind: 'OFFICIAL',
    applicabilities: OFFICIAL,
  },
  [ApplicationStageType.LICENCE_ISSUANCE]: {
    scope: 'APPLICATION',
    label: 'Licence issuance',
    kind: 'OFFICIAL',
    // Always required: the recorded DMT endorsement is what completes an
    // application (Chunk 16), so no version may exempt it.
    applicabilities: [StageApplicability.REQUIRED],
  },
};

export const ALL_STAGE_TYPES = Object.keys(
  STAGE_CATALOG,
) as ApplicationStageType[];

export function stageScope(stageType: ApplicationStageType): StageScope {
  return STAGE_CATALOG[stageType].scope;
}

export function applicabilityAllowed(
  stageType: ApplicationStageType,
  applicability: StageApplicability,
): boolean {
  return STAGE_CATALOG[stageType].applicabilities.includes(applicability);
}

/**
 * Theory (written-test) training follows the official written test:
 * - written test REQUIRED ⇒ training is offered (REQUIRED or OPTIONAL);
 * - written test EXEMPT ⇒ training not needed by default (EXEMPT or OPTIONAL);
 * - written test CONDITIONAL ⇔ training CONDITIONAL (resolved together).
 */
export function theoryMatchesWrittenTest(
  writtenTest: StageApplicability,
  theory: StageApplicability,
): boolean {
  switch (writtenTest) {
    case StageApplicability.REQUIRED:
      return (
        theory === StageApplicability.REQUIRED ||
        theory === StageApplicability.OPTIONAL
      );
    case StageApplicability.EXEMPT:
      return (
        theory === StageApplicability.EXEMPT ||
        theory === StageApplicability.OPTIONAL
      );
    case StageApplicability.CONDITIONAL:
      return theory === StageApplicability.CONDITIONAL;
    case StageApplicability.OPTIONAL:
      // An official test is never optional for the school to skip.
      return false;
  }
}
