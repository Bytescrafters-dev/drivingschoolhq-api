import {
  ApplicationStageType as Stage,
  EligibilityEvaluationPoint as Point,
  EligibilityRuleType as Rule,
  StageApplicability as A,
} from '../../../generated/prisma/enums.js';
import type {
  EligibilityRule,
  VersionDetails,
} from '../interfaces/regulatory-config.js';
import { stageScope } from './stage-catalog.js';
import { validateVersion } from './version-validation.js';

const KNOWN = new Set(['A1', 'A', 'B1', 'B', 'C1', 'C', 'D1', 'D']);

const cls = (code: string) => ({ id: `id-${code}`, code, name: code });

function stages(
  overrides: Partial<Record<Stage, A>> = {},
): VersionDetails['stageRequirements'] {
  const base: Record<Stage, A> = {
    MEDICAL_ASSESSMENT: A.REQUIRED,
    THEORY_TRAINING: A.OPTIONAL,
    WRITTEN_TEST: A.REQUIRED,
    LEARNER_PERMIT: A.REQUIRED,
    PRACTICAL_TRAINING: A.OPTIONAL,
    PRACTICAL_TEST: A.REQUIRED,
    LICENCE_ISSUANCE: A.REQUIRED,
    ...overrides,
  };
  return Object.entries(base).map(([stageType, applicability], i) => ({
    id: `s${i}`,
    stageType: stageType as Stage,
    scope: stageScope(stageType as Stage),
    applicability,
    instructions: null,
    sortOrder: i + 1,
  }));
}

function rule(overrides: Partial<EligibilityRule>): EligibilityRule {
  return {
    id: 'r',
    code: 'AGE',
    title: 'Age',
    description: null,
    ruleType: Rule.MINIMUM_AGE,
    parameters: { years: 18 },
    evaluationPoint: Point.PRACTICAL_TEST,
    requiresAcknowledgement: true,
    sortOrder: 1,
    regulatoryReference: null,
    verificationNote: null,
    vehicleClasses: [],
    ...overrides,
  };
}

function version(
  overrides: Partial<Parameters<typeof validateVersion>[0]> = {},
): Parameters<typeof validateVersion>[0] {
  return {
    collectsExistingLicence: false,
    vehicleClasses: [cls('B')],
    documentRequirements: [],
    stageRequirements: stages(),
    eligibilityRules: [rule({})],
    ...overrides,
  };
}

const codes = (v: Parameters<typeof validateVersion>[0]) =>
  validateVersion(v, KNOWN).map((i) => i.code);

describe('validateVersion', () => {
  it('accepts a complete configuration', () => {
    expect(validateVersion(version(), KNOWN)).toEqual([]);
  });

  it('requires classes and every supported stage (EXEMPT, not missing)', () => {
    const issues = validateVersion(
      version({
        vehicleClasses: [],
        stageRequirements: stages().filter(
          (s) => s.stageType !== Stage.LEARNER_PERMIT,
        ),
      }),
      KNOWN,
    );
    expect(issues).toEqual([
      expect.objectContaining({ code: 'NO_VEHICLE_CLASSES' }),
      expect.objectContaining({
        code: 'STAGE_MISSING',
        ref: Stage.LEARNER_PERMIT,
      }),
    ]);
  });

  it.each([
    [A.REQUIRED, A.EXEMPT, false],
    [A.REQUIRED, A.OPTIONAL, true],
    [A.EXEMPT, A.EXEMPT, true],
    [A.EXEMPT, A.REQUIRED, false],
    [A.CONDITIONAL, A.CONDITIONAL, true],
    [A.CONDITIONAL, A.OPTIONAL, false],
    [A.OPTIONAL, A.OPTIONAL, false],
  ])(
    'written test %s with theory training %s is valid: %s',
    (written, theory, valid) => {
      const result = codes(
        version({
          stageRequirements: stages({
            WRITTEN_TEST: written,
            THEORY_TRAINING: theory,
          }),
        }),
      );
      expect(result.includes('THEORY_DOES_NOT_FOLLOW_WRITTEN_TEST')).toBe(
        !valid,
      );
    },
  );

  it.each([
    'MEDICAL_ASSESSMENT',
    'WRITTEN_TEST',
    'LEARNER_PERMIT',
    'PRACTICAL_TEST',
    'LICENCE_ISSUANCE',
  ] as const)('never lets the official %s stage be OPTIONAL', (stage) => {
    expect(
      validateVersion(
        version({ stageRequirements: stages({ [stage]: A.OPTIONAL }) }),
        KNOWN,
      ),
    ).toContainEqual(
      expect.objectContaining({
        code: 'STAGE_APPLICABILITY_NOT_ALLOWED',
        ref: stage,
      }),
    );
  });

  it.each([A.EXEMPT, A.CONDITIONAL])(
    'always requires licence issuance (never %s)',
    (applicability) => {
      expect(
        codes(
          version({
            stageRequirements: stages({ LICENCE_ISSUANCE: applicability }),
          }),
        ),
      ).toEqual(['STAGE_APPLICABILITY_NOT_ALLOWED']);
    },
  );

  it('keeps practical training a school activity (never CONDITIONAL)', () => {
    expect(
      codes(
        version({
          stageRequirements: stages({ PRACTICAL_TRAINING: A.CONDITIONAL }),
        }),
      ),
    ).toEqual(['STAGE_APPLICABILITY_NOT_ALLOWED']);
    expect(
      codes(
        version({
          stageRequirements: stages({ PRACTICAL_TRAINING: A.EXEMPT }),
        }),
      ),
    ).toEqual([]);
  });

  it('rejects inactive document types', () => {
    expect(
      codes(
        version({
          documentRequirements: [
            {
              id: 'd',
              documentType: {
                id: 'dt',
                code: 'OLD_FORM',
                name: 'Old',
                isActive: false,
              },
              isRequired: true,
              label: 'Old',
              instructions: null,
              sortOrder: 1,
            },
          ],
        }),
      ),
    ).toEqual(['DOCUMENT_TYPE_INACTIVE']);
  });

  it('checks rule points, parameters and class scope', () => {
    expect(
      codes(
        version({
          eligibilityRules: [
            rule({
              code: 'P1',
              evaluationPoint: Point.REGISTRATION,
              ruleType: Rule.MINIMUM_PERMIT_HOLDING_PERIOD,
              parameters: { months: 3 },
            }),
            rule({ code: 'P2', parameters: { years: 0 } }),
            rule({
              code: 'P3',
              ruleType: Rule.MINIMUM_HEIGHT,
              evaluationPoint: Point.REGISTRATION,
              parameters: { centimetres: 150 },
              vehicleClasses: [cls('C')],
            }),
          ],
        }),
      ),
    ).toEqual([
      'RULE_EVALUATION_POINT_NOT_ALLOWED',
      'RULE_PARAMETERS_INVALID',
      'RULE_CLASS_NOT_ALLOWED',
    ]);
  });

  it('rejects class codes outside the catalogue in parameters', () => {
    expect(
      codes(
        version({
          collectsExistingLicence: true,
          eligibilityRules: [
            rule({
              ruleType: Rule.EXISTING_VEHICLE_CLASS_REQUIRED,
              evaluationPoint: Point.REGISTRATION,
              parameters: { anyOfClassCodes: ['B', 'ZZ'] },
            }),
          ],
        }),
      ),
    ).toEqual(['RULE_PARAMETERS_INVALID']);
  });

  it('needs existing-licence details for rules that use them', () => {
    const holding = rule({
      ruleType: Rule.MINIMUM_LICENCE_HOLDING_PERIOD,
      evaluationPoint: Point.DMT_APPLICATION,
      parameters: { months: 24, qualifyingClassCodes: ['B'] },
    });
    expect(codes(version({ eligibilityRules: [holding] }))).toEqual([
      'EXISTING_LICENCE_NOT_COLLECTED',
    ]);
    expect(
      codes(
        version({ eligibilityRules: [holding], collectsExistingLicence: true }),
      ),
    ).toEqual([]);
  });
});
