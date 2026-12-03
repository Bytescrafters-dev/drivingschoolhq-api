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
  lockById(tenantId: string, id: string): Promise<Customer | null>;
  /** Same duplicate errors as create. */
  update(tenantId: string, id: string, change: CustomerChange): Promise<void>;
  setStatus(
    tenantId: string,
    id: string,
    change: CustomerStatusChange,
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
  list(
    tenantId: string,
    filter: CustomerListFilter,
    page: { page: number; pageSize: number },
  ): Promise<{ items: CustomerSummary[]; total: number }>;
}
