import type {
  BloodGroup,
  CustomerStatus,
  District,
  DrivingConditionType,
  Gender,
  PreferredLanguage,
} from '../../generated/prisma/enums.js';

export const CUSTOMER_REPOSITORY = Symbol('CUSTOMER_REPOSITORY');

/** Current personal, contact and address details (not identity). */
export interface CustomerProfile {
  lastName: string;
  otherNames: string;
  nameWithInitials: string;
  /** Calendar date (UTC midnight). */
  dateOfBirth: Date;
  gender: Gender;
  heightCm: number | null;
  bloodGroup: BloodGroup | null;
  phone: string;
  email: string | null;
  addressLine1: string;
  addressLine2: string | null;
  city: string;
  district: District;
  postalCode: string | null;
  nationality: string;
  preferredLanguage: PreferredLanguage | null;
}

/** Normalized identity. At least one of NIC / passport is present. */
export interface CustomerIdentity {
  /** Display form (trimmed, uppercased). */
  nicNumber: string | null;
  /** Canonical 12-digit form; unique per tenant. */
  nicKey: string | null;
  passportNumber: string | null;
  passportCountry: string | null;
}

export interface DrivingCondition {
  type: DrivingConditionType;
  note: string | null;
}

/** The current profile photo (an immutable stored file). */
export interface ProfilePhotoRef {
  fileId: string;
  uploadedAt: Date;
}

export interface PersonRef {
  id: string;
  fullName: string;
}

/** What lists and identity lookups show. */
export interface CustomerSummary {
  id: string;
  tenantId: string;
  customerNumber: string;
  lastName: string;
  otherNames: string;
  nameWithInitials: string;
  nicNumber: string | null;
  passportNumber: string | null;
  passportCountry: string | null;
  phone: string;
  status: CustomerStatus;
  registeredBranch: { id: string; name: string };
  conditionTypes: DrivingConditionType[];
  profilePhoto: ProfilePhotoRef | null;
  createdAt: Date;
}

export interface Customer extends CustomerProfile, CustomerIdentity {
  id: string;
  tenantId: string;
  customerNumber: string;
  registeredBranch: { id: string; name: string };
  status: CustomerStatus;
  deactivatedAt: Date | null;
  deactivatedBy: PersonRef | null;
  deactivationReason: string | null;
  createdBy: PersonRef;
  createdAt: Date;
  updatedAt: Date;
  drivingConditions: DrivingCondition[];
  profilePhoto: ProfilePhotoRef | null;
}

/**
 * What a row lock returns: the customer's own columns plus its conditions.
 * Deliberately one relation at most, so the read inside a transaction never
 * issues parallel queries on the transaction's single connection.
 */
export interface LockedCustomer extends CustomerProfile, CustomerIdentity {
  id: string;
  tenantId: string;
  registeredBranchId: string;
  status: CustomerStatus;
  deactivationReason: string | null;
  profilePhotoFileId: string | null;
  drivingConditions: DrivingCondition[];
}

export interface NewCustomer extends CustomerProfile, CustomerIdentity {
  tenantId: string;
  registeredBranchId: string;
  customerNumber: string;
  createdByTenantUserId: string;
  drivingConditions: DrivingCondition[];
}

export type CustomerChange = Partial<CustomerProfile & CustomerIdentity>;

export type CustomerStatusChange =
  | {
      status: 'INACTIVE';
      at: Date;
      byTenantUserId: string;
      reason: string;
    }
  | { status: 'ACTIVE' };

export interface IdentityQuery {
  nicKey?: string;
  passportNumber?: string;
  /** Narrows a passport match; any country when omitted. */
  passportCountry?: string;
}

/** The identifiers needed to name a duplicate; no relations. */
export interface IdentityMatch {
  id: string;
  customerNumber: string;
  nicNumber: string | null;
  passportNumber: string | null;
  passportCountry: string | null;
}

export type CustomerSort = 'createdAt' | 'name' | 'customerNumber';

export interface CustomerListFilter {
  /** Omitted = any status. */
  status?: CustomerStatus;
  registeredBranchId?: string;
  /** Raw search text; the repository matches identifiers by prefix. */
  search?: string;
  sort: CustomerSort;
}

export interface CustomerRepository {
  /**
   * Inserts the customer and its conditions. Throws CUSTOMER_NIC_ALREADY_EXISTS
   * / CUSTOMER_PASSPORT_ALREADY_EXISTS on a unique-index race.
   */
  create(customer: NewCustomer): Promise<string>;
  findById(tenantId: string, id: string): Promise<Customer | null>;
  /** SELECT … FOR UPDATE; call inside a transaction. */
  lockById(tenantId: string, id: string): Promise<LockedCustomer | null>;
  /** Whether the customer has a DRAFT, ACTIVE or ON_HOLD licence application. */
  hasOpenLicenceApplication(tenantId: string, id: string): Promise<boolean>;
  /** Same duplicate errors as create. */
  update(tenantId: string, id: string, change: CustomerChange): Promise<void>;
  setStatus(
    tenantId: string,
    id: string,
    change: CustomerStatusChange,
  ): Promise<void>;
  /** Points the current photo at an AVAILABLE file (null removes it). */
  setProfilePhoto(
    tenantId: string,
    id: string,
    fileId: string | null,
  ): Promise<void>;
  /** Makes the customer's conditions exactly `conditions` (one per type). */
  replaceConditions(
    tenantId: string,
    customerId: string,
    conditions: DrivingCondition[],
    actorTenantUserId: string,
  ): Promise<void>;
  /** Exact identity matches (any status), within the tenant only. */
  findByIdentity(
    tenantId: string,
    query: IdentityQuery,
  ): Promise<CustomerSummary[]>;
  /**
   * Same matches as findByIdentity, flat (safe to call inside a transaction:
   * no relation queries).
   */
  findIdentityMatches(
    tenantId: string,
    query: IdentityQuery,
  ): Promise<IdentityMatch[]>;
  list(
    tenantId: string,
    filter: CustomerListFilter,
    page: { page: number; pageSize: number },
  ): Promise<{ items: CustomerSummary[]; total: number }>;
}
