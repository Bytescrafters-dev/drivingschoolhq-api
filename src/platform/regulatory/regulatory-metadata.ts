import {
  EligibilityEvaluationPoint,
  StageApplicability,
} from '../../generated/prisma/enums.js';
import type { VehicleClass } from '../../reference-data/vehicle-classes/interfaces/vehicle-class.repository.js';
import { RULE_TYPES } from './domain/eligibility-rule-parameters.js';
import { ALL_STAGE_TYPES, STAGE_CATALOG } from './domain/stage-catalog.js';

/**
 * What the admin UI needs to build editors: supported stages with their fixed
 * scope, applicability values, rule types with parameters and allowed
 * evaluation points, and the DMT vehicle classes (DMT order). Derived from
 * code and the catalogue, so it never drifts from validation.
 */
export function regulatoryMetadata(vehicleClasses: VehicleClass[]) {
  return {
    vehicleClasses: vehicleClasses.map(({ id, code, name, description }) => ({
      id,
      code,
      name,
      description,
    })),
    stageTypes: ALL_STAGE_TYPES.map((stageType) => ({
      stageType,
      label: STAGE_CATALOG[stageType].label,
      scope: STAGE_CATALOG[stageType].scope,
      kind: STAGE_CATALOG[stageType].kind,
      applicabilities: STAGE_CATALOG[stageType].applicabilities,
    })),
    stageApplicabilities: Object.values(StageApplicability),
    evaluationPoints: Object.values(EligibilityEvaluationPoint),
    ruleTypes: Object.entries(RULE_TYPES).map(([ruleType, spec]) => ({
      ruleType,
      parameters: spec.parameters,
      evaluationPoints: spec.points,
      usesExistingLicence: spec.usesExistingLicence,
    })),
  };
}
