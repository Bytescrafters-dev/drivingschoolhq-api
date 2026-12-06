import { randomUUID } from 'node:crypto';
import { CustomerStatus } from '../../src/generated/prisma/enums.js';
import { CustomersService } from '../../src/customers/customers.service.js';
import {
  nicTaken,
  passportTaken,
} from '../../src/customers/customer-identity.js';
import type {
  Customer,
  CustomerChange,
  CustomerListFilter,
  CustomerRepository,
  CustomerStatusChange,
  CustomerSummary,
  DrivingCondition,
  IdentityQuery,
  LockedCustomer,
  NewCustomer,
} from '../../src/customers/interfaces/customer.repository.js';
import type { AuthenticatedTenantUser } from '../../src/tenant/auth/interfaces/authenticated-tenant-user.js';
import { TenantAuditService } from '../../src/tenant/audit/tenant-audit.service.js';
import type { TenantSequenceRepository } from '../../src/tenant/sequences/interfaces/tenant-sequence.repository.js';
import { StorageService } from '../../src/storage/storage.service.js';
import { FixedClock, passthroughTx } from './fakes.js';
import {
  InMemoryObjectStorage,
  InMemoryStoredFileRepository,
} from './storage-fakes.js';
import { FakeTenantAuditRepository } from './tenant-auth-fakes.js';

export class InMemoryTenantSequenceRepository implements TenantSequenceRepository {
  readonly values = new Map<string, number>();
  async next(tenantId: string, key: string) {
    const id = `${tenantId}:${key}`;
    const value = (this.values.get(id) ?? 0) + 1;
    this.values.set(id, value);
    return value;
  }
}

/** Mimics the database: unique NIC key / passport+country per tenant. */
export class InMemoryCustomerRepository implements CustomerRepository {
  readonly rows: Customer[] = [];

  private assertUnique(candidate: Customer) {
    for (const row of this.rows) {
      if (row.id === candidate.id || row.tenantId !== candidate.tenantId) {
        continue;
      }
      if (candidate.nicKey && row.nicKey === candidate.nicKey) {
        throw nicTaken();
      }
      if (
        candidate.passportNumber &&
        row.passportNumber === candidate.passportNumber &&
        row.passportCountry === candidate.passportCountry
      ) {
        throw passportTaken();
      }
    }
  }

  async create({
    drivingConditions,
    registeredBranchId,
    createdByTenantUserId,
    ...input
  }: NewCustomer) {
    const now = new Date();
    const customer: Customer = {
      ...input,
      id: randomUUID(),
      registeredBranch: { id: registeredBranchId, name: 'Branch' },
      status: CustomerStatus.ACTIVE,
      deactivatedAt: null,
      deactivatedBy: null,
      deactivationReason: null,
      createdBy: { id: createdByTenantUserId, fullName: 'Staff' },
      createdAt: now,
      updatedAt: now,
      drivingConditions: [...drivingConditions],
      profilePhoto: null,
    };
    this.assertUnique(customer);
    this.rows.push(customer);
    return customer.id;
  }

  async findById(tenantId: string, id: string) {
    const row = this.rows.find((r) => r.tenantId === tenantId && r.id === id);
    return row ? structuredClone(row) : null;
  }

  async lockById(tenantId: string, id: string): Promise<LockedCustomer | null> {
    const row = await this.findById(tenantId, id);
    if (!row) return null;
    const {
      registeredBranch,
      profilePhoto,
      customerNumber: _number,
      deactivatedAt: _deactivatedAt,
      deactivatedBy: _deactivatedBy,
      createdBy: _createdBy,
      createdAt: _createdAt,
      updatedAt: _updatedAt,
      ...rest
    } = row;
    return {
      ...rest,
      registeredBranchId: registeredBranch.id,
      profilePhotoFileId: profilePhoto?.fileId ?? null,
    };
  }

  /** Customers (by id) that tests mark as having an open application. */
  readonly withOpenApplication = new Set<string>();

  async hasOpenLicenceApplication(_tenantId: string, id: string) {
    return this.withOpenApplication.has(id);
  }

  async update(tenantId: string, id: string, change: CustomerChange) {
    const row = this.rows.find((r) => r.tenantId === tenantId && r.id === id)!;
    this.assertUnique({ ...row, ...change });
    Object.assign(row, change);
  }

  async setStatus(tenantId: string, id: string, change: CustomerStatusChange) {
    const row = this.rows.find((r) => r.tenantId === tenantId && r.id === id)!;
    if (change.status === 'INACTIVE') {
      Object.assign(row, {
        status: CustomerStatus.INACTIVE,
        deactivatedAt: change.at,
        deactivatedBy: { id: change.byTenantUserId, fullName: 'Staff' },
        deactivationReason: change.reason,
      });
    } else {
      Object.assign(row, {
        status: CustomerStatus.ACTIVE,
        deactivatedAt: null,
        deactivatedBy: null,
        deactivationReason: null,
      });
    }
  }

  async setProfilePhoto(tenantId: string, id: string, fileId: string | null) {
    const row = this.rows.find((r) => r.tenantId === tenantId && r.id === id)!;
    row.profilePhoto = fileId ? { fileId, uploadedAt: new Date() } : null;
  }

  async replaceConditions(
    tenantId: string,
    customerId: string,
    conditions: DrivingCondition[],
  ) {
    const row = this.rows.find(
      (r) => r.tenantId === tenantId && r.id === customerId,
    )!;
    row.drivingConditions = [...conditions];
  }

  async findIdentityMatches(tenantId: string, query: IdentityQuery) {
    return (await this.findByIdentity(tenantId, query)).map(
      ({ id, customerNumber, nicNumber, passportNumber, passportCountry }) => ({
        id,
        customerNumber,
        nicNumber,
        passportNumber,
        passportCountry,
      }),
    );
  }

  async findByIdentity(tenantId: string, query: IdentityQuery) {
    return this.rows
      .filter(
        (r) =>
          r.tenantId === tenantId &&
          ((query.nicKey && r.nicKey === query.nicKey) ||
            (query.passportNumber &&
              r.passportNumber === query.passportNumber &&
              (!query.passportCountry ||
                r.passportCountry === query.passportCountry))),
      )
      .map(toSummary);
  }

  async list(
    tenantId: string,
    filter: CustomerListFilter,
    page: { page: number; pageSize: number },
  ) {
    const items = this.rows
      .filter(
        (r) =>
          r.tenantId === tenantId &&
          (!filter.status || r.status === filter.status) &&
          (!filter.registeredBranchId ||
            r.registeredBranch.id === filter.registeredBranchId),
      )
      .map(toSummary);
    const start = (page.page - 1) * page.pageSize;
    return {
      items: items.slice(start, start + page.pageSize),
      total: items.length,
    };
  }
}

function toSummary(row: Customer): CustomerSummary {
  return {
    id: row.id,
    tenantId: row.tenantId,
    customerNumber: row.customerNumber,
    lastName: row.lastName,
    otherNames: row.otherNames,
    nameWithInitials: row.nameWithInitials,
    nicNumber: row.nicNumber,
    passportNumber: row.passportNumber,
    passportCountry: row.passportCountry,
    phone: row.phone,
    status: row.status,
    registeredBranch: row.registeredBranch,
    conditionTypes: row.drivingConditions.map((c) => c.type),
    profilePhoto: row.profilePhoto,
    createdAt: row.createdAt,
  };
}

export function staffActor(tenantId = randomUUID()): AuthenticatedTenantUser {
  return {
    id: randomUUID(),
    tenantId,
    email: 'desk@school.lk',
    fullName: 'Desk',
    role: 'FRONT_DESK',
    sessionId: randomUUID(),
    mustChangePassword: false,
    branchAccess: 'ALL',
    defaultBranchId: randomUUID(),
  };
}

export function customersSetup() {
  const customers = new InMemoryCustomerRepository();
  const sequences = new InMemoryTenantSequenceRepository();
  const audit = new FakeTenantAuditRepository();
  const clock = new FixedClock();
  const objects = new InMemoryObjectStorage();
  const files = new InMemoryStoredFileRepository();
  const storage = new StorageService(files, objects, clock);
  const service = new CustomersService(
    customers,
    sequences,
    new TenantAuditService(audit),
    storage,
    passthroughTx,
    clock,
  );
  const actor = staffActor();
  const branch = { id: randomUUID(), tenantId: actor.tenantId, name: 'Main' };
  return {
    service,
    customers,
    sequences,
    audit,
    clock,
    actor,
    branch,
    storage,
    objects,
    files,
  };
}
