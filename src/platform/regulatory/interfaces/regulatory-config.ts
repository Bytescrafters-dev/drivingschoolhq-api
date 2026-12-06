import type {
  ApplicationStageType,
  EligibilityEvaluationPoint,
  EligibilityRuleType,
  LicenceApplicationTypeStatus,
  RegulatoryVersionStatus,
  StageApplicability,
} from '../../../generated/prisma/enums.js';
import type { RuleParameters } from '../domain/eligibility-rule-parameters.js';
import type { StageScope } from '../domain/stage-catalog.js';

export interface ApplicationType {
  id: string;
  code: string;
  name: string;
  description: string | null;
  status: LicenceApplicationTypeStatus;
  sortOrder: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface DocumentType {
  id: string;
  code: string;
  name: string;
  description: string | null;
  isActive: boolean;
  sortOrder: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface AdminRef {
  id: string;
  fullName: string;
}

export interface ClassRef {
  id: string;
  code: string;
  name: string;
}

/** Version metadata without its configuration lists. */
export interface VersionSummary {
  id: string;
  applicationTypeId: string;
  versionNumber: number;
  status: RegulatoryVersionStatus;
  changeSummary: string | null;
  basedOnVersionId: string | null;
  effectiveFrom: Date | null;
  publishedAt: Date | null;
  publishedBy: AdminRef | null;
  retiredAt: Date | null;
  retiredBy: AdminRef | null;
  createdBy: AdminRef | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface VersionHeader {
  instructions: string | null;
  collectsExistingLicence: boolean;
  changeSummary: string | null;
  regulatorySource: string | null;
  verificationNotes: string | null;
}

export interface DocumentRequirement {
  id: string;
  documentType: {
    id: string;
    code: string;
    name: string;
    isActive: boolean;
  };
  isRequired: boolean;
  label: string;
  instructions: string | null;
  sortOrder: number;
}

export interface StageRequirement {
  id: string;
  stageType: ApplicationStageType;
  scope: StageScope;
  applicability: StageApplicability;
  instructions: string | null;
  sortOrder: number;
}

export interface EligibilityRule {
  id: string;
  code: string;
  title: string;
  description: string | null;
  ruleType: EligibilityRuleType;
  parameters: RuleParameters;
  evaluationPoint: EligibilityEvaluationPoint;
  requiresAcknowledgement: boolean;
  sortOrder: number;
  regulatoryReference: string | null;
  verificationNote: string | null;
  /** Empty = applies to every requested class. */
  vehicleClasses: ClassRef[];
}

/** A version with its whole configuration. */
export interface VersionDetails extends VersionSummary, VersionHeader {
  applicationType: { id: string; code: string; name: string };
  vehicleClasses: ClassRef[];
  documentRequirements: DocumentRequirement[];
  stageRequirements: StageRequirement[];
  eligibilityRules: EligibilityRule[];
}

// ---------------------------------------------------------------------------
// Inputs to the repositories (already validated and resolved to ids).
// ---------------------------------------------------------------------------

export interface NewDocumentRequirement {
  documentTypeId: string;
  isRequired: boolean;
  label: string;
  instructions: string | null;
  sortOrder: number;
}

export interface NewStageRequirement {
  stageType: ApplicationStageType;
  applicability: StageApplicability;
  instructions: string | null;
  sortOrder: number;
}

export interface NewEligibilityRule {
  code: string;
  title: string;
  description: string | null;
  ruleType: EligibilityRuleType;
  parameters: RuleParameters;
  evaluationPoint: EligibilityEvaluationPoint;
  requiresAcknowledgement: boolean;
  sortOrder: number;
  regulatoryReference: string | null;
  verificationNote: string | null;
  vehicleClassIds: string[];
}
