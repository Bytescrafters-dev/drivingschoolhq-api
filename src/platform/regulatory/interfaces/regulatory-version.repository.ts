import type { RegulatoryVersionStatus } from '../../../generated/prisma/enums.js';
import type {
  NewDocumentRequirement,
  NewEligibilityRule,
  NewStageRequirement,
  VersionDetails,
  VersionHeader,
  VersionSummary,
} from './regulatory-config.js';

export const REGULATORY_VERSION_REPOSITORY = Symbol(
  'REGULATORY_VERSION_REPOSITORY',
);

/** The flat row a lock returns (no relations). */
export interface LockedVersion {
  id: string;
  applicationTypeId: string;
  versionNumber: number;
  status: RegulatoryVersionStatus;
  effectiveFrom: Date | null;
}

export interface NewVersion {
  applicationTypeId: string;
  versionNumber: number;
  createdById: string;
  basedOnVersionId: string | null;
}

/**
 * Versions of application types and their configuration. Reads of whole
 * versions issue one query at a time (safe inside a transaction).
 */
export interface RegulatoryVersionRepository {
  findDetails(id: string): Promise<VersionDetails | null>;
  listForType(applicationTypeId: string): Promise<VersionSummary[]>;
  /** SELECT … FOR UPDATE on the version row. */
  lock(id: string): Promise<LockedVersion | null>;
  findDraftId(applicationTypeId: string): Promise<string | null>;
  /** Draft version id per application type (types without one are absent). */
  draftIds(applicationTypeIds: string[]): Promise<Map<string, string>>;
  /** The version's application type (no lock), or null when unknown. */
  applicationTypeIdOf(id: string): Promise<string | null>;
  maxVersionNumber(applicationTypeId: string): Promise<number>;
  /**
   * Latest effective date among versions that took or will take effect
   * (versions retired before their effective date never apply).
   */
  latestEffectiveFrom(applicationTypeId: string): Promise<Date | null>;
  /**
   * The version in force at `at`: the latest non-draft version effective by
   * then that ever took effect. Returned even when RETIRED, so the caller
   * can tell "withdrawn" from "none".
   */
  versionInForce(
    applicationTypeId: string,
    at: Date,
  ): Promise<{ id: string; status: RegulatoryVersionStatus } | null>;
  /** Same as versionInForce for many types at once. */
  versionsInForce(
    applicationTypeIds: string[],
    at: Date,
  ): Promise<Map<string, VersionSummary>>;

  /** Creates an empty draft; throws REGULATORY_DRAFT_EXISTS on a race. */
  create(input: NewVersion): Promise<string>;
  /** Copies header and all configuration lists from one version to another. */
  copyContent(fromId: string, toId: string): Promise<void>;
  updateHeader(id: string, change: Partial<VersionHeader>): Promise<void>;
  replaceVehicleClasses(id: string, vehicleClassIds: string[]): Promise<void>;
  replaceDocumentRequirements(
    id: string,
    requirements: NewDocumentRequirement[],
  ): Promise<void>;
  replaceStageRequirements(
    id: string,
    stages: NewStageRequirement[],
  ): Promise<void>;
  replaceEligibilityRules(
    id: string,
    rules: NewEligibilityRule[],
  ): Promise<void>;
  publish(
    id: string,
    input: {
      effectiveFrom: Date;
      publishedAt: Date;
      publishedById: string;
      changeSummary: string;
    },
  ): Promise<void>;
  retire(id: string, input: { at: Date; byId: string }): Promise<void>;
  /** Deletes a DRAFT and its configuration. */
  delete(id: string): Promise<void>;
}
