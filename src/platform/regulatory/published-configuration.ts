import { STAGE_CATALOG } from './domain/stage-catalog.js';
import type {
  ClassRef,
  VersionDetails,
} from './interfaces/regulatory-config.js';

/**
 * A published version as the driving-school side sees it. Built here, on the
 * platform side of the boundary, so platform-internal data (research notes,
 * change summaries, admin identities, catalogue state) can never leak to
 * schools through a forgotten mapper.
 *
 * Labels and instructions are the version's own (immutable) values; the
 * application type name is the catalogue's current display name.
 */
export interface PublishedConfiguration {
  id: string;
  versionNumber: number;
  effectiveFrom: Date;
  applicationType: { id: string; code: string; name: string };
  instructions: string | null;
  regulatorySource: string | null;
  collectsExistingLicence: boolean;
  vehicleClasses: ClassRef[];
  documentRequirements: {
    id: string;
    documentType: { id: string; code: string };
    isRequired: boolean;
    label: string;
    instructions: string | null;
    sortOrder: number;
  }[];
  stageRequirements: {
    id: string;
    stageType: VersionDetails['stageRequirements'][number]['stageType'];
    scope: VersionDetails['stageRequirements'][number]['scope'];
    applicability: VersionDetails['stageRequirements'][number]['applicability'];
    /** Display name from the software's stage catalogue. */
    label: string;
    kind: 'OFFICIAL' | 'SCHOOL_ACTIVITY';
    instructions: string | null;
    sortOrder: number;
  }[];
  eligibilityRules: {
    id: string;
    code: string;
    title: string;
    description: string | null;
    ruleType: VersionDetails['eligibilityRules'][number]['ruleType'];
    parameters: VersionDetails['eligibilityRules'][number]['parameters'];
    evaluationPoint: VersionDetails['eligibilityRules'][number]['evaluationPoint'];
    requiresAcknowledgement: boolean;
    sortOrder: number;
    regulatoryReference: string | null;
    vehicleClasses: ClassRef[];
  }[];
}

export function toPublishedConfiguration(
  version: VersionDetails,
): PublishedConfiguration {
  return {
    id: version.id,
    versionNumber: version.versionNumber,
    effectiveFrom: version.effectiveFrom!,
    applicationType: version.applicationType,
    instructions: version.instructions,
    regulatorySource: version.regulatorySource,
    collectsExistingLicence: version.collectsExistingLicence,
    vehicleClasses: version.vehicleClasses,
    documentRequirements: version.documentRequirements.map((d) => ({
      id: d.id,
      documentType: { id: d.documentType.id, code: d.documentType.code },
      isRequired: d.isRequired,
      label: d.label,
      instructions: d.instructions,
      sortOrder: d.sortOrder,
    })),
    stageRequirements: version.stageRequirements.map((s) => ({
      id: s.id,
      stageType: s.stageType,
      scope: s.scope,
      applicability: s.applicability,
      label: STAGE_CATALOG[s.stageType].label,
      kind: STAGE_CATALOG[s.stageType].kind,
      instructions: s.instructions,
      sortOrder: s.sortOrder,
    })),
    eligibilityRules: version.eligibilityRules.map((r) => ({
      id: r.id,
      code: r.code,
      title: r.title,
      description: r.description,
      ruleType: r.ruleType,
      parameters: r.parameters,
      evaluationPoint: r.evaluationPoint,
      requiresAcknowledgement: r.requiresAcknowledgement,
      sortOrder: r.sortOrder,
      regulatoryReference: r.regulatoryReference,
      vehicleClasses: r.vehicleClasses,
    })),
  };
}
