import type {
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
  dmtApplicationDate: Date | null;
}

export interface LicenceApplicationDetails {
  id: string;
  tenantId: string;
  applicationNumber: string;
  scanIdentifier: string;
  status: LicenceApplicationStatus;
  revision: number;
  dmtApplicationDate: Date | null;
  activatedAt: Date | null;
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
  vehicleClassIds: string[];
  snapshot: ApplicantSnapshotData;
  capturedAt: Date;
  existingLicence: ExistingLicenceData | null;
}

export type ApplicationSort = 'createdAt' | 'applicationNumber' | 'name';

export interface ApplicationListFilter {
  branchId: string;
  status?: LicenceApplicationStatus;
  applicationTypeId?: string;
  vehicleClassCode?: string;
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
  /** Vehicle class ids currently requested (lean, transaction-safe). */
  vehicleClassIds(tenantId: string, applicationId: string): Promise<string[]>;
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
  replaceVehicleClasses(
    tenantId: string,
    applicationId: string,
    vehicleClassIds: string[],
  ): Promise<void>;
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
  setDmtApplicationDate(
    tenantId: string,
    id: string,
    date: Date | null,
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
      reason: string;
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
