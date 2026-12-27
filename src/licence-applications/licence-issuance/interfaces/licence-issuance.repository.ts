import type {
  LicenceIssuanceEventKind,
  LicenceIssuanceStatus,
  LicenceIssuanceType,
} from '../../../generated/prisma/enums.js';

export const LICENCE_ISSUANCE_REPOSITORY = Symbol(
  'LICENCE_ISSUANCE_REPOSITORY',
);

export interface IssuanceClassRow {
  id: string;
  applicationVehicleClassId: string;
  vehicleClassCode: string;
  practicalTestAttemptId: string | null;
  learnerPermitEntitlementId: string | null;
  endorsedDate: Date | null;
}

export interface IssuanceRow {
  id: string;
  applicationId: string;
  applicationStageId: string;
  issuanceType: LicenceIssuanceType;
  issuedDate: Date;
  expiryDate: Date | null;
  officialReference: string | null;
  notes: string | null;
  fileId: string | null;
  status: LicenceIssuanceStatus;
  voidedAt: Date | null;
  voidReason: string | null;
  version: number;
  clientRequestId: string | null;
  confirmedAt: Date;
  confirmedByTenantUserId: string;
  lastCorrectedAt: Date | null;
  classes: IssuanceClassRow[];
}

export interface Person {
  id: string;
  fullName: string;
}

export interface IssuanceEventView {
  id: string;
  kind: LicenceIssuanceEventKind;
  previous: unknown;
  next: unknown;
  notes: string | null;
  actor: Person;
  createdAt: Date;
}

/** An issuance as shown (with people, the permit numbers and events). */
export interface IssuanceView extends IssuanceRow {
  confirmedBy: Person;
  voidedBy: Person | null;
  lastCorrectedBy: Person | null;
  classes: (IssuanceClassRow & {
    entitlement: {
      permitId: string;
      entitlementIssuedDate: Date;
      permitIssuedDate: Date;
      permitExpiryDate: Date;
    } | null;
    passDate: Date | null;
  })[];
  events: IssuanceEventView[];
}

export interface NewIssuance {
  tenantId: string;
  applicationId: string;
  applicationStageId: string;
  issuedDate: Date;
  expiryDate: Date | null;
  officialReference: string | null;
  notes: string | null;
  fileId: string | null;
  clientRequestId: string | null;
  confirmedByTenantUserId: string;
  confirmedAt: Date;
  classes: Omit<IssuanceClassRow, 'id'>[];
}

export interface IssuanceChange {
  issuedDate?: Date;
  expiryDate?: Date | null;
  officialReference?: string | null;
  notes?: string | null;
  fileId?: string | null;
  status?: LicenceIssuanceStatus;
  voidedAt?: Date;
  voidedByTenantUserId?: string;
  voidReason?: string;
  lastCorrectedAt?: Date;
  lastCorrectedByTenantUserId?: string;
}

export interface IssuanceClassChange {
  learnerPermitEntitlementId?: string | null;
  endorsedDate?: Date | null;
}

export interface NewIssuanceEvent {
  tenantId: string;
  applicationId: string;
  issuanceId: string;
  kind: LicenceIssuanceEventKind;
  previous?: Record<string, unknown> | null;
  next?: Record<string, unknown> | null;
  notes?: string | null;
  fileId?: string | null;
  actorTenantUserId: string;
}

/** A learner permit entitlement of the application (source evidence). */
export interface EntitlementFact {
  id: string;
  applicationVehicleClassId: string;
  isCurrent: boolean;
  status: string;
}

export interface LicenceIssuanceRepository {
  /** Maps the "one RECORDED per application" index to a conflict. */
  create(issuance: NewIssuance): Promise<string>;
  find(tenantId: string, id: string): Promise<IssuanceRow | null>;
  findByRequest(
    tenantId: string,
    clientRequestId: string,
  ): Promise<IssuanceRow | null>;
  /** The effective (RECORDED) issuance of an application. */
  findRecorded(
    tenantId: string,
    applicationId: string,
  ): Promise<IssuanceRow | null>;
  /** Version-guarded (false: changed meanwhile). */
  update(
    tenantId: string,
    applicationId: string,
    id: string,
    change: IssuanceChange,
    expectedVersion: number,
  ): Promise<boolean>;
  updateClass(
    tenantId: string,
    applicationId: string,
    id: string,
    change: IssuanceClassChange,
  ): Promise<void>;
  addEvent(event: NewIssuanceEvent): Promise<void>;
  entitlements(
    tenantId: string,
    applicationId: string,
  ): Promise<EntitlementFact[]>;
  /** Every issuance of an application (newest first), as shown. */
  views(tenantId: string, applicationId: string): Promise<IssuanceView[]>;
}
