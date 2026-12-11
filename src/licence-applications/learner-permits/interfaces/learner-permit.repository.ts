import type {
  LearnerPeriodContinuity,
  LearnerPermitEntitlementStatus,
  LearnerPermitEventKind,
  LearnerPermitIssuanceType,
  LearnerPermitStatus,
} from '../../../generated/prisma/enums.js';
import type { PersonRef } from '../../applications/interfaces/licence-application.repository.js';
import type {
  EntitlementRecord,
  PermitRecord,
} from '../domain/permit-coverage.js';
import type { EntitlementValues } from '../domain/permit-rules.js';

export const LEARNER_PERMIT_REPOSITORY = Symbol('LEARNER_PERMIT_REPOSITORY');

export interface NewPermit {
  tenantId: string;
  applicationId: string;
  applicationStageId: string;
  permitNumber: string | null;
  issuedDate: Date;
  expiryDate: Date;
  issuingOffice: string | null;
  issuanceType: LearnerPermitIssuanceType;
  previousPermitId: string | null;
  prerequisiteReconciliationReason: string | null;
  fileId: string | null;
  notes: string | null;
  clientRequestId: string | null;
  recordedByTenantUserId: string;
}

export interface NewEntitlement extends EntitlementValues {
  tenantId: string;
  applicationId: string;
  permitId: string;
  previousEntitlementId: string | null;
  recordedByTenantUserId: string;
}

export type PermitChange = Partial<{
  permitNumber: string | null;
  issuedDate: Date;
  expiryDate: Date;
  issuingOffice: string | null;
  notes: string | null;
  status: LearnerPermitStatus;
  statusEffectiveDate: Date | null;
  statusReason: string | null;
  statusReference: string | null;
  statusRecordedAt: Date | null;
  statusRecordedByTenantUserId: string | null;
  fileId: string | null;
}>;

export type EntitlementChange = Partial<{
  entitlementIssuedDate: Date;
  entitlementExpiryDate: Date | null;
  continuity: LearnerPeriodContinuity;
  recognisedLearnerSinceDate: Date | null;
  continuityReference: string | null;
  continuityConfirmedAt: Date | null;
  continuityConfirmedByTenantUserId: string | null;
  isCurrent: boolean;
  status: LearnerPermitEntitlementStatus;
  statusEffectiveDate: Date | null;
  statusRecordedAt: Date | null;
  officialRestrictions: string | null;
  notes: string | null;
  confirmedAt: Date;
}>;

export interface NewPermitEvent {
  tenantId: string;
  applicationId: string;
  permitId: string;
  entitlementId?: string | null;
  kind: LearnerPermitEventKind;
  previous?: Record<string, unknown> | null;
  next?: Record<string, unknown> | null;
  notes?: string | null;
  fileId?: string | null;
  actorTenantUserId: string;
}

export interface PermitEventView {
  id: string;
  entitlementId: string | null;
  kind: LearnerPermitEventKind;
  previous: unknown;
  next: unknown;
  notes: string | null;
  fileId: string | null;
  actor: PersonRef;
  createdAt: Date;
}

export interface EntitlementView extends EntitlementRecord {
  vehicleClassCode: string;
  recordedBy: PersonRef;
  continuityConfirmedAt: Date | null;
  continuityConfirmedBy: PersonRef | null;
}

export interface PermitView extends PermitRecord {
  recordedBy: PersonRef;
  statusRecordedBy: PersonRef | null;
  entitlements: EntitlementView[];
  events: PermitEventView[];
  feeRevision: {
    id: string;
    revisionNumber: number;
    previousAmount: string | null;
    agreedAmount: string;
    agreedAt: Date;
    agreedBy: PersonRef;
  } | null;
}

/**
 * Learner permits and their class entitlements (Chunk 13). Lean single-table
 * reads (transaction-safe) except `views`, which is for reads outside
 * transactions. All lookups are tenant-scoped.
 */
export interface LearnerPermitRepository {
  /** REQUEST_ID_REUSED when the request id belongs to another permit. */
  createPermit(permit: NewPermit): Promise<string>;
  /**
   * LEARNER_PERMIT_DUPLICATE_CURRENT_ENTITLEMENT when the class already has
   * a current entitlement (the partial unique index decides under races).
   */
  createEntitlement(entitlement: NewEntitlement): Promise<string>;
  findPermit(tenantId: string, id: string): Promise<PermitRecord | null>;
  findPermitByRequest(
    tenantId: string,
    clientRequestId: string,
  ): Promise<PermitRecord | null>;
  findEntitlement(
    tenantId: string,
    id: string,
  ): Promise<(EntitlementRecord & { applicationId: string }) | null>;
  listPermits(tenantId: string, applicationId: string): Promise<PermitRecord[]>;
  listEntitlements(
    tenantId: string,
    applicationId: string,
  ): Promise<EntitlementRecord[]>;
  /** Versioned when `expectedVersion` is given; always bumps the version. */
  updatePermit(
    tenantId: string,
    applicationId: string,
    id: string,
    change: PermitChange,
    expectedVersion?: number,
  ): Promise<boolean>;
  updateEntitlement(
    tenantId: string,
    applicationId: string,
    id: string,
    change: EntitlementChange,
    expectedVersion?: number,
  ): Promise<boolean>;
  addEvent(event: NewPermitEvent): Promise<void>;
  /** When each class was last withdrawn by a class amendment. */
  lastWithdrawals(
    tenantId: string,
    applicationId: string,
  ): Promise<Map<string, Date>>;
  /** Every permit with entitlements, events and any linked fee (newest first). */
  views(tenantId: string, applicationId: string): Promise<PermitView[]>;
}
