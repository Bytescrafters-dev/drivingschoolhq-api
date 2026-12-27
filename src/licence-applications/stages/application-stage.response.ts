import { STAGE_CATALOG } from '../../platform/regulatory/domain/stage-catalog.js';
import {
  toMedicalSummaryResponse,
  toRestrictedMedicalSummaryResponse,
} from '../medical/medical-assessment.response.js';
import { toTheorySummaryResponse } from '../theory-training/theory-training.response.js';
import { toWrittenTestSummaryResponse } from '../written-tests/written-test.response.js';
import { toPermitSummaryResponse } from '../learner-permits/learner-permit.response.js';
import { toPracticalSummaryResponse } from '../practical-training/practical-training.response.js';
import { toPracticalTestStageResponse } from '../practical-tests/practical-test.response.js';
import { toIssuanceStageResponse } from '../licence-issuance/licence-issuance.response.js';
import type { StageListing } from './application-stages.service.js';
import { effectiveApplicability } from './stage-rules.js';

/**
 * Stages in display order: shared stages and each class's stages by the
 * catalogue order, classes by their catalogue order.
 */
export function toStagesResponse(
  {
    stages,
    medical,
    theory,
    writtenTest,
    learnerPermit,
    practical,
    practicalTest,
    licenceIssuance,
  }: StageListing,
  /** Full medical summary only with MEDICAL_ASSESSMENTS_VIEW. */
  withMedicalDetails: boolean,
) {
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
      // The medical stage's derived progress summary (no medical details).
      ...(s.stageType === 'MEDICAL_ASSESSMENT'
        ? {
            medical: !medical
              ? null
              : withMedicalDetails
                ? toMedicalSummaryResponse(medical)
                : toRestrictedMedicalSummaryResponse(medical),
          }
        : {}),
      // Written test training progress (counts and codes, no feedback).
      ...(s.stageType === 'THEORY_TRAINING'
        ? { theory: theory ? toTheorySummaryResponse(theory) : null }
        : {}),
      // The official written test (attempt-derived; no money).
      ...(s.stageType === 'WRITTEN_TEST'
        ? {
            writtenTest: writtenTest
              ? toWrittenTestSummaryResponse(writtenTest)
              : null,
          }
        : {}),
      // Learner permit coverage and live validity (no permit numbers).
      ...(s.stageType === 'LEARNER_PERMIT'
        ? {
            learnerPermit: learnerPermit
              ? toPermitSummaryResponse(learnerPermit)
              : null,
          }
        : {}),
      // This class's practical training, with the application's overall
      // status (counts and codes, no feedback).
      ...(s.stageType === 'PRACTICAL_TRAINING'
        ? {
            practical: practical
              ? toPracticalSummaryResponse(
                  practical,
                  s.applicationVehicleClass?.id ?? null,
                )
              : null,
          }
        : {}),
      // This class's official practical test, with the application's overall
      // position (the licence issuance prerequisite; no money).
      ...(s.stageType === 'PRACTICAL_TEST'
        ? {
            practicalTest: practicalTest
              ? toPracticalTestStageResponse(
                  practicalTest,
                  s.applicationVehicleClass?.id ?? null,
                )
              : null,
          }
        : {}),
      // The recorded DMT endorsement (the stage's fact; completing the
      // application is separate: GET …/finalization-readiness).
      ...(s.stageType === 'LICENCE_ISSUANCE'
        ? { licenceIssuance: toIssuanceStageResponse(licenceIssuance) }
        : {}),
    })),
  };
}
