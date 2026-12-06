import { ApplicationStageType } from '../../../generated/prisma/enums.js';
import type { VersionDetails } from '../interfaces/regulatory-config.js';
import {
  parseRuleParameters,
  RULE_TYPES,
  referencedClassCodes,
  RuleParameterError,
} from './eligibility-rule-parameters.js';
import {
  ALL_STAGE_TYPES,
  applicabilityAllowed,
  STAGE_CATALOG,
  theoryMatchesWrittenTest,
} from './stage-catalog.js';

export interface ValidationIssue {
  code: string;
  message: string;
  /** What the issue is about (a stage type, rule or document code). */
  ref?: string;
}

/**
 * Publication checks of a version's whole configuration. Drafts may be
 * incomplete; only a version without issues can be published.
 * `knownClassCodes` is the current vehicle-class catalogue.
 */
export function validateVersion(
  version: Pick<
    VersionDetails,
    | 'collectsExistingLicence'
    | 'vehicleClasses'
    | 'documentRequirements'
    | 'stageRequirements'
    | 'eligibilityRules'
  >,
  knownClassCodes: ReadonlySet<string>,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const allowedClasses = new Set(version.vehicleClasses.map((c) => c.code));

  if (allowedClasses.size === 0) {
    issues.push({
      code: 'NO_VEHICLE_CLASSES',
      message: 'Allow at least one vehicle class',
    });
  }

  for (const doc of version.documentRequirements) {
    if (!doc.documentType.isActive) {
      issues.push({
        code: 'DOCUMENT_TYPE_INACTIVE',
        message: `Document type ${doc.documentType.code} is inactive`,
        ref: doc.documentType.code,
      });
    }
  }

  const stages = new Map(
    version.stageRequirements.map((s) => [s.stageType, s.applicability]),
  );
  for (const stageType of ALL_STAGE_TYPES) {
    if (!stages.has(stageType)) {
      issues.push({
        code: 'STAGE_MISSING',
        message: `Configure ${stageType} (use EXEMPT when it does not apply)`,
        ref: stageType,
      });
    }
  }
  for (const stage of version.stageRequirements) {
    if (!applicabilityAllowed(stage.stageType, stage.applicability)) {
      issues.push({
        code: 'STAGE_APPLICABILITY_NOT_ALLOWED',
        message: `${stage.stageType} cannot be ${stage.applicability} (allowed: ${STAGE_CATALOG[stage.stageType].applicabilities.join(', ')})`,
        ref: stage.stageType,
      });
    }
  }
  const written = stages.get(ApplicationStageType.WRITTEN_TEST);
  const theory = stages.get(ApplicationStageType.THEORY_TRAINING);
  if (written && theory && !theoryMatchesWrittenTest(written, theory)) {
    issues.push({
      code: 'THEORY_DOES_NOT_FOLLOW_WRITTEN_TEST',
      message: `Written test training ${theory} does not fit a written test that is ${written}`,
      ref: ApplicationStageType.THEORY_TRAINING,
    });
  }

  for (const rule of version.eligibilityRules) {
    const spec = RULE_TYPES[rule.ruleType];
    if (!spec.points.includes(rule.evaluationPoint)) {
      issues.push({
        code: 'RULE_EVALUATION_POINT_NOT_ALLOWED',
        message: `${rule.code}: ${rule.ruleType} cannot be evaluated at ${rule.evaluationPoint}`,
        ref: rule.code,
      });
    }
    try {
      const parameters = parseRuleParameters(rule.ruleType, rule.parameters);
      const unknown = referencedClassCodes(parameters).filter(
        (code) => !knownClassCodes.has(code),
      );
      if (unknown.length > 0) {
        issues.push({
          code: 'RULE_PARAMETERS_INVALID',
          message: `${rule.code}: unknown vehicle class ${unknown.join(', ')}`,
          ref: rule.code,
        });
      }
    } catch (error) {
      if (!(error instanceof RuleParameterError)) throw error;
      issues.push({
        code: 'RULE_PARAMETERS_INVALID',
        message: `${rule.code}: ${error.message}`,
        ref: rule.code,
      });
    }
    const outside = rule.vehicleClasses.filter(
      (c) => !allowedClasses.has(c.code),
    );
    if (outside.length > 0) {
      issues.push({
        code: 'RULE_CLASS_NOT_ALLOWED',
        message: `${rule.code}: applies to ${outside.map((c) => c.code).join(', ')}, which this version does not allow`,
        ref: rule.code,
      });
    }
    if (spec.usesExistingLicence && !version.collectsExistingLicence) {
      issues.push({
        code: 'EXISTING_LICENCE_NOT_COLLECTED',
        message: `${rule.code}: ${rule.ruleType} needs existing-licence details; enable collectsExistingLicence`,
        ref: rule.code,
      });
    }
  }
  return issues;
}
