import type {
  ApplicationColorLabel,
  ApplicationVehicleClassStatus,
  District,
  DrivingConditionType,
  Gender,
  LicenceApplicationStatus,
} from '../../../generated/prisma/enums.js';

export const LICENCE_APPLICATION_REPOSITORY = Symbol(
  'LICENCE_APPLICATION_REPOSITORY',
);

export const OPEN_STATUSES: readonly LicenceApplicationStatus[] = [
  'DRAFT',
  'ACTIVE',
  'ON_HOLD',
];

/** Final statuses: the application is read-only. */
export const CLOSED_STATUSES: readonly LicenceApplicationStatus[] = [
  'COMPLETED',
  'REJECTED',
  'CANCELLED',
  'ABANDONED',
];

/** A list filter value: one status, a group, or ALL. */
export type ApplicationStatusFilter =
  LicenceApplicationStatus | 'OPEN' | 'CLOSED' | 'ALL';

/** The statuses a filter value stands for (undefined = any). */
export function statusesFor(
  filter: ApplicationStatusFilter,
): LicenceApplicationStatus[] | undefined {
  switch (filter) {
    case 'ALL':
      return undefined;
    case 'OPEN':
      return [...OPEN_STATUSES];
    case 'CLOSED':
      return [...CLOSED_STATUSES];
    default:
      return [filter];
  }
}

/** The applicant details frozen for one application. */
export interface ApplicantSnapshotData {
  lastName: string;
  otherNames: string;
  nameWithInitials: string;
  /** Calendar date (UTC midnight). */
  dateOfBirth: Date;
  gender: Gender;
  nicNumber: string | null;
  nicKey: string | null;
  passportNumber: string | null;
  passportCountry: string | null;
  nationality: string;
  phone: string;
  email: string | null;
  addressLine1: string;
  addressLine2: string | null;
  city: string;
  district: District;
  postalCode: string | null;
  heightCm: number | null;
  photoFileId: string | null;
  drivingConditionTypes: DrivingConditionType[];
  requiresSpecialAssessment: boolean;
}

export interface ExistingLicenceData {
  licenceNumber: string | null;
  currentCardIssuedAt: Date | null;
  expiresAt: Date | null;
  classes: { vehicleClassId: string; firstObtainedAt: Date | null }[];
}

export interface PersonRef {
  id: string;
  fullName: string;
}

/** The flat row a lock returns (no relations). */
export interface LockedApplication {
  id: string;
  tenantId: string;
  branchId: string;
  customerId: string;
  applicationTypeVersionId: string;
  status: LicenceApplicationStatus;
  revision: number;
  financialSequence: number;
  dmtApplicationDate: Date | null;
  dmtBarcode: string | null;
  labels: ApplicationColorLabel[];
}

/** A requested class row (lean). */
export interface ApplicationVehicleClassRow {
  id: string;
  vehicleClassId: string;
  status: ApplicationVehicleClassStatus;
}

export interface LicenceApplicationDetails {
  id: string;
  tenantId: string;
  applicationNumber: string;
  scanIdentifier: string;
  status: LicenceApplicationStatus;
  revision: number;
  financialSequence: number;
  dmtApplicationDate: Date | null;
  dmtBarcode: string | null;
  labels: ApplicationColorLabel[];
  activatedAt: Date | null;
  heldAt: Date | null;
  holdReason: string | null;
  finalizedAt: Date | null;
  finalizedBy: PersonRef | null;
  finalizationReason: string | null;
  branch: { id: string; name: string };
  customer: { id: string; customerNumber: string; updatedAt: Date };
  version: {
    id: string;
    versionNumber: number;
    applicationType: { id: string; code: string; name: string };
  };
  vehicleClasses: {
    id: string;
    vehicleClass: { id: string; code: string; name: string };
    status: ApplicationVehicleClassStatus;
    withdrawnAt: Date | null;
  }[];
  applicantSnapshot: ApplicantSnapshotData & {
    capturedAt: Date;
    lockedAt: Date | null;
  };
  existingLicence: {
    licenceNumber: string | null;
    currentCardIssuedAt: Date | null;
    expiresAt: Date | null;
    classes: {
      vehicleClass: { id: string; code: string; name: string };
      firstObtainedAt: Date | null;
    }[];
  } | null;
  createdBy: PersonRef;
  createdAt: Date;
  updatedAt: Date;
}

/** What a Student Training ID scan returns (minimal; no identity numbers). */
export interface ApplicationScanView {
  id: string;
  applicationNumber: string;
  status: LicenceApplicationStatus;
  branch: { id: string; name: string };
  applicationType: { code: string; name: string };
  applicant: { nameWithInitials: string; photoFileId: string | null };
  /** ACTIVE classes only. */
  vehicleClasses: { code: string; name: string }[];
}

export type ScanLookup =
  { scanIdentifier: string } | { applicationNumber: string };

export interface LicenceApplicationSummary {
  id: string;
  applicationNumber: string;
  status: LicenceApplicationStatus;
  branch: { id: string; name: string };
  applicationType: { id: string; code: string; name: string };
  customer: { id: string; customerNumber: string };
  applicant: {
    lastName: string;
    otherNames: string;
    nameWithInitials: string;
    nicNumber: string | null;
    passportNumber: string | null;
    passportCountry: string | null;
  };
  vehicleClassCodes: string[];
  dmtApplicationDate: Date | null;
  dmtBarcode: string | null;
  labels: ApplicationColorLabel[];
  createdAt: Date;
}

export interface NewLicenceApplication {
  tenantId: string;
  branchId: string;
  customerId: string;
  applicationTypeVersionId: string;
  applicationNumber: string;
  scanIdentifier: string;
  createdByTenantUserId: string;
  /** The client's request id (idempotent retries). */
  creationRequestId: string;
  vehicleClassIds: string[];
  snapshot: ApplicantSnapshotData;
  capturedAt: Date;
  existingLicence: ExistingLicenceData | null;
}

export type ApplicationSort = 'createdAt' | 'applicationNumber' | 'name';

export interface ApplicationListFilter {
  branchId: string;
  /** Any of these statuses; undefined = any status. */
  statuses?: LicenceApplicationStatus[];
  applicationTypeId?: string;
  vehicleClassCode?: string;
  /** Any of these labels (OR); undefined or empty = no label filter. */
  labels?: ApplicationColorLabel[];
  search?: string;
  sort: ApplicationSort;
}

/**
 * Licence applications and their snapshots. Every operation is scoped to a
 * tenant; callers check branch access. findDetails/list/listForCustomer read
 * several relations per query: call them outside transactions.
 */
export interface LicenceApplicationRepository {
  /**
   * Creates the application with its snapshot, existing licence and classes.
   * Throws CUSTOMER_HAS_OPEN_APPLICATION when the one-open index is violated.
   */
  create(input: NewLicenceApplication): Promise<string>;
  findDetails(
    tenantId: string,
    id: string,
  ): Promise<LicenceApplicationDetails | null>;
  /**
   * The application with this scan identifier or number in the branch, for
   * a Student Training ID scan. Several relations: call outside transactions.
   */
  findScanView(
    tenantId: string,
    branchId: string,
    lookup: ScanLookup,
  ): Promise<ApplicationScanView | null>;
  /** SELECT … FOR UPDATE; call inside a transaction. */
  lock(tenantId: string, id: string): Promise<LockedApplication | null>;
  /** The customer's open application, if any (lean, transaction-safe). */
  findOpenForCustomer(
    tenantId: string,
    customerId: string,
  ): Promise<{
    id: string;
    applicationNumber: string;
    status: LicenceApplicationStatus;
    branchId: string;
  } | null>;
  /** The application a create request id made, if any (lean). */
  findByCreationRequest(
    tenantId: string,
    creationRequestId: string,
  ): Promise<{ id: string; customerId: string } | null>;
  /** Every requested class row, withdrawn included (lean). */
  listVehicleClasses(
    tenantId: string,
    applicationId: string,
  ): Promise<ApplicationVehicleClassRow[]>;
  /** New ACTIVE class rows; returns their ids keyed by vehicle class id. */
  addVehicleClasses(
    tenantId: string,
    applicationId: string,
    vehicleClassIds: string[],
  ): Promise<Map<string, string>>;
  /** ACTIVE ⇄ WITHDRAWN (withdrawnAt set or cleared). Rows are never deleted. */
  setVehicleClassStatus(
    tenantId: string,
    applicationId: string,
    ids: string[],
    status: 'ACTIVE' | 'WITHDRAWN',
    at: Date,
  ): Promise<void>;
  /**
   * COMPLETED (an effective practical test pass) or back to ACTIVE; only
   * between those two statuses (a withdrawn class is never touched).
   */
  setVehicleClassCompletion(
    tenantId: string,
    applicationId: string,
    id: string,
    completed: boolean,
  ): Promise<void>;
  /** The recorded existing licence (lean: one relation). */
  findExistingLicence(
    tenantId: string,
    applicationId: string,
  ): Promise<ExistingLicenceData | null>;
  /** The current snapshot values (lean, transaction-safe). */
  findSnapshot(
    tenantId: string,
    applicationId: string,
  ): Promise<ApplicantSnapshotData | null>;
  replaceExistingLicence(
    tenantId: string,
    applicationId: string,
    licence: ExistingLicenceData | null,
  ): Promise<void>;
  replaceSnapshot(
    tenantId: string,
    applicationId: string,
    snapshot: ApplicantSnapshotData,
    capturedAt: Date,
  ): Promise<void>;
  /** The application (in the tenant) holding the barcode, other than `exceptId`. */
  findByDmtBarcode(
    tenantId: string,
    barcode: string,
    exceptId: string,
  ): Promise<{
    id: string;
    applicationNumber: string;
    branchId: string;
  } | null>;
  /** Throws DMT_BARCODE_ALREADY_USED when another application holds it. */
  setDmtLodgement(
    tenantId: string,
    id: string,
    date: Date | null,
    barcode: string | null,
  ): Promise<void>;
  /** Replaces the label set (callers lock the row and pass a canonical set). */
  setLabels(
    tenantId: string,
    id: string,
    labels: ApplicationColorLabel[],
  ): Promise<void>;
  /** DRAFT → ACTIVE; locks the applicant snapshot. */
  activate(tenantId: string, id: string, at: Date): Promise<void>;
  /** ACTIVE → ON_HOLD (reason) or back (null). */
  setHold(
    tenantId: string,
    id: string,
    hold: { at: Date; reason: string } | null,
  ): Promise<void>;
  /** revision + 1 (a fact used by reviews changed). */
  bumpRevision(tenantId: string, id: string): Promise<void>;
  finalize(
    tenantId: string,
    id: string,
    change: {
      status: LicenceApplicationStatus;
      at: Date;
      byTenantUserId: string;
      reason: string | null;
    },
  ): Promise<void>;
  list(
    tenantId: string,
    filter: ApplicationListFilter,
    page: { page: number; pageSize: number },
  ): Promise<{ items: LicenceApplicationSummary[]; total: number }>;
  /** The customer's applications in the given branches, newest first. */
  listForCustomer(
    tenantId: string,
    customerId: string,
    branchIds: string[],
  ): Promise<LicenceApplicationSummary[]>;
}
