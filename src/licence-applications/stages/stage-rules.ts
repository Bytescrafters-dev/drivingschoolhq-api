import { StageApplicability } from '../../generated/prisma/enums.js';
import type { PublishedConfiguration } from '../../platform/regulatory/published-configuration.js';
import type { NewStage } from './interfaces/application-stage.repository.js';

/**
 * The stages an application needs from its pinned version: one per shared
 * requirement, one per class-level requirement and requested class.
 */
export function plannedStages(
  version: Pick<PublishedConfiguration, 'stageRequirements'>,
  applicationVehicleClassIds: readonly string[],
): NewStage[] {
  return version.stageRequirements.flatMap((requirement): NewStage[] => {
    const base = {
      stageRequirementId: requirement.id,
      stageType: requirement.stageType,
      configuredApplicability: requirement.applicability,
    };
    return requirement.scope === 'VEHICLE_CLASS'
      ? applicationVehicleClassIds.map((id) => ({
          ...base,
          applicationVehicleClassId: id,
        }))
      : [{ ...base, applicationVehicleClassId: null }];
  });
}

/**
 * Applicability in force: a determined CONDITIONAL stage uses its decision;
 * an undetermined one stays CONDITIONAL (never treated as EXEMPT).
 */
export function effectiveApplicability(stage: {
  configuredApplicability: StageApplicability;
  resolvedApplicability: StageApplicability | null;
}): StageApplicability {
  return stage.resolvedApplicability ?? stage.configuredApplicability;
}

/**
 * Written-test training follows a determined written test: offered when
 * the test is required, not needed when it is exempt.
 */
export function theoryFollowing(
  writtenTest: 'REQUIRED' | 'EXEMPT',
): StageApplicability {
  return writtenTest === StageApplicability.REQUIRED
    ? StageApplicability.OPTIONAL
    : StageApplicability.EXEMPT;
}
