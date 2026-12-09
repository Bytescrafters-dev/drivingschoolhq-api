import { STAGE_CATALOG } from '../../platform/regulatory/domain/stage-catalog.js';
import type { StageView } from './interfaces/application-stage.repository.js';
import { effectiveApplicability } from './stage-rules.js';

/**
 * Stages in display order: shared stages and each class's stages by the
 * catalogue order, classes by their catalogue order.
 */
export function toStagesResponse(stages: StageView[]) {
  const order = Object.keys(STAGE_CATALOG);
  const sorted = [...stages].sort(
    (a, b) =>
      order.indexOf(a.stageType) - order.indexOf(b.stageType) ||
      (a.applicationVehicleClass?.vehicleClass.sortOrder ?? 0) -
        (b.applicationVehicleClass?.vehicleClass.sortOrder ?? 0),
  );
  return {
    items: sorted.map((s) => ({
      id: s.id,
      stageType: s.stageType,
      label: STAGE_CATALOG[s.stageType].label,
      kind: STAGE_CATALOG[s.stageType].kind,
      scope: STAGE_CATALOG[s.stageType].scope,
      vehicleClass: s.applicationVehicleClass
        ? {
            applicationVehicleClassId: s.applicationVehicleClass.id,
            id: s.applicationVehicleClass.vehicleClass.id,
            code: s.applicationVehicleClass.vehicleClass.code,
            name: s.applicationVehicleClass.vehicleClass.name,
            status: s.applicationVehicleClass.status,
          }
        : null,
      configuredApplicability: s.configuredApplicability,
      resolvedApplicability: s.resolvedApplicability,
      /** Undetermined CONDITIONAL stays CONDITIONAL (never "exempt"). */
      applicability: effectiveApplicability(s),
      needsDetermination:
        s.configuredApplicability === 'CONDITIONAL' &&
        s.resolvedApplicability === null,
      progressStatus: s.progressStatus,
      determinedBy: s.determinedBy,
      determinedAt: s.determinedAt,
      determinationNotes: s.determinationNotes,
      determinations: s.determinations,
    })),
  };
}
