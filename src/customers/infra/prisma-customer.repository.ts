import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client.js';
import {
  CustomerStatus,
  LicenceApplicationStatus,
} from '../../generated/prisma/enums.js';
import { violatedUniqueIndex } from '../../prisma/prisma-errors.js';
import { TransactionManager } from '../../prisma/transaction-manager.js';
import { nicTaken, passportTaken } from '../customer-identity.js';
import { customerSearchTerms } from '../customer-search.js';
import type {
  Customer,
  CustomerChange,
  CustomerListFilter,
  CustomerRepository,
  CustomerStatusChange,
  CustomerSummary,
  DrivingCondition,
  IdentityMatch,
  IdentityQuery,
  LockedCustomer,
  NewCustomer,
  ProfilePhotoRef,
} from '../interfaces/customer.repository.js';

const PERSON = { select: { id: true, fullName: true } } as const;
const PHOTO = { select: { id: true, availableAt: true } } as const;
const BRANCH = { select: { id: true, name: true } } as const;

const SUMMARY_SELECT = {
  id: true,
  tenantId: true,
  customerNumber: true,
  lastName: true,
  otherNames: true,
  nameWithInitials: true,
  nicNumber: true,
  passportNumber: true,
  passportCountry: true,
  phone: true,
  status: true,
  registeredBranch: BRANCH,
  drivingConditions: { select: { type: true }, orderBy: { type: 'asc' } },
  profilePhoto: PHOTO,
  createdAt: true,
} as const satisfies Prisma.CustomerSelect;

const CUSTOMER_SELECT = {
  id: true,
  tenantId: true,
  customerNumber: true,
  registeredBranch: BRANCH,
  lastName: true,
  otherNames: true,
  nameWithInitials: true,
  nicNumber: true,
  nicKey: true,
  passportNumber: true,
  passportCountry: true,
  dateOfBirth: true,
  gender: true,
  heightCm: true,
  bloodGroup: true,
  phone: true,
  email: true,
  addressLine1: true,
  addressLine2: true,
  city: true,
  district: true,
  postalCode: true,
  nationality: true,
  preferredLanguage: true,
  status: true,
  deactivatedAt: true,
  deactivatedBy: PERSON,
  deactivationReason: true,
  createdBy: PERSON,
  createdAt: true,
  updatedAt: true,
  drivingConditions: {
    select: { type: true, note: true },
    orderBy: { type: 'asc' },
  },
  profilePhoto: PHOTO,
} as const satisfies Prisma.CustomerSelect;

/** Row-lock read: own columns plus one relation (see LockedCustomer). */
const LOCK_SELECT = {
  id: true,
  tenantId: true,
  registeredBranchId: true,
  lastName: true,
  otherNames: true,
  nameWithInitials: true,
  nicNumber: true,
  nicKey: true,
  passportNumber: true,
  passportCountry: true,
  dateOfBirth: true,
  gender: true,
  heightCm: true,
  bloodGroup: true,
  phone: true,
  email: true,
  addressLine1: true,
  addressLine2: true,
  city: true,
  district: true,
  postalCode: true,
  nationality: true,
  preferredLanguage: true,
  status: true,
  deactivationReason: true,
  profilePhotoFileId: true,
  drivingConditions: {
    select: { type: true, note: true },
    orderBy: { type: 'asc' },
  },
} as const satisfies Prisma.CustomerSelect;

type SummaryRow = Prisma.CustomerGetPayload<{ select: typeof SUMMARY_SELECT }>;
type CustomerRow = Prisma.CustomerGetPayload<{
  select: typeof CUSTOMER_SELECT;
}>;

function toPhoto(
  photo: { id: string; availableAt: Date | null } | null,
): ProfilePhotoRef | null {
  return photo?.availableAt
    ? { fileId: photo.id, uploadedAt: photo.availableAt }
    : null;
}

function toCustomer({ profilePhoto, ...row }: CustomerRow): Customer {
  return { ...row, profilePhoto: toPhoto(profilePhoto) };
}

const NIC_INDEX = 'customers_tenantId_nicKey_key';
const PASSPORT_INDEX = 'customers_tenantId_passportCountry_passportNumber_key';

/** Identities are unique per tenant only, so the errors leak nothing. */
function mapUniqueViolation(error: unknown): never {
  const index = violatedUniqueIndex(error, [NIC_INDEX, PASSPORT_INDEX]);
  if (index === NIC_INDEX) throw nicTaken();
  if (index === PASSPORT_INDEX) throw passportTaken();
  throw error;
}

function toSummary({
  drivingConditions,
  profilePhoto,
  ...row
}: SummaryRow): CustomerSummary {
  return {
    ...row,
    conditionTypes: drivingConditions.map((c) => c.type),
    profilePhoto: toPhoto(profilePhoto),
  };
}

function sortOrder(
  sort: CustomerListFilter['sort'],
): Prisma.CustomerOrderByWithRelationInput[] {
  if (sort === 'name') {
    return [{ lastName: 'asc' }, { otherNames: 'asc' }, { id: 'asc' }];
  }
  if (sort === 'customerNumber') return [{ customerNumber: 'asc' }];
  return [{ createdAt: 'desc' }, { id: 'desc' }];
}

function searchWhere(search: string | undefined): Prisma.CustomerWhereInput[] {
  const terms = search ? customerSearchTerms(search) : null;
  if (!terms) return [];
  const { identifier, oldNicKeyPrefix, customerNumber, phonePrefix, text } =
    terms;
  const or: Prisma.CustomerWhereInput[] = [
    { lastName: { contains: text, mode: 'insensitive' } },
    { otherNames: { contains: text, mode: 'insensitive' } },
    { nameWithInitials: { contains: text, mode: 'insensitive' } },
  ];
  if (customerNumber) or.push({ customerNumber: { contains: customerNumber } });
  if (identifier) {
    or.push(
      { nicNumber: { startsWith: identifier } },
      { nicKey: { startsWith: identifier } },
      { passportNumber: { startsWith: identifier } },
    );
  }
  if (oldNicKeyPrefix) or.push({ nicKey: { startsWith: oldNicKeyPrefix } });
  if (phonePrefix) or.push({ phone: { startsWith: phonePrefix } });
  return [{ OR: or }];
}

@Injectable()
export class PrismaCustomerRepository implements CustomerRepository {
  constructor(private readonly tx: TransactionManager) {}

  async create({ drivingConditions, ...customer }: NewCustomer) {
    try {
      const created = await this.tx.client.customer.create({
        data: customer,
        select: { id: true },
      });
      if (drivingConditions.length > 0) {
        await this.tx.client.customerDrivingCondition.createMany({
          data: drivingConditions.map((c) => ({
            tenantId: customer.tenantId,
            customerId: created.id,
            type: c.type,
            note: c.note,
            createdByTenantUserId: customer.createdByTenantUserId,
          })),
        });
      }
      return created.id;
    } catch (error) {
      mapUniqueViolation(error);
    }
  }

  async findById(tenantId: string, id: string): Promise<Customer | null> {
    const row = await this.tx.client.customer.findFirst({
      where: { tenantId, id },
      select: CUSTOMER_SELECT,
    });
    return row ? toCustomer(row) : null;
  }

  async setProfilePhoto(tenantId: string, id: string, fileId: string | null) {
    await this.tx.client.customer.update({
      where: { tenantId_id: { tenantId, id } },
      data: { profilePhotoFileId: fileId },
      select: { id: true },
    });
  }

  async lockById(tenantId: string, id: string): Promise<LockedCustomer | null> {
    await this.tx.client.$queryRaw`
      SELECT id FROM customers
      WHERE id = ${id}::uuid AND "tenantId" = ${tenantId}::uuid
      FOR UPDATE`;
    // Not findById: its several relations would be loaded as parallel
    // queries on the transaction's single connection.
    return this.tx.client.customer.findFirst({
      where: { tenantId, id },
      select: LOCK_SELECT,
    });
  }

  async hasOpenLicenceApplication(
    tenantId: string,
    id: string,
  ): Promise<boolean> {
    // Read-only check on the applications table (its module depends on this
    // one, so the reverse lookup is a query, not a module import).
    const open = await this.tx.client.licenceApplication.findFirst({
      where: {
        tenantId,
        customerId: id,
        status: {
          in: [
            LicenceApplicationStatus.DRAFT,
            LicenceApplicationStatus.ACTIVE,
            LicenceApplicationStatus.ON_HOLD,
          ],
        },
      },
      select: { id: true },
    });
    return open !== null;
  }

  async update(tenantId: string, id: string, change: CustomerChange) {
    try {
      await this.tx.client.customer.update({
        where: { tenantId_id: { tenantId, id } },
        data: change,
        select: { id: true },
      });
    } catch (error) {
      mapUniqueViolation(error);
    }
  }

  async setStatus(tenantId: string, id: string, change: CustomerStatusChange) {
    await this.tx.client.customer.update({
      where: { tenantId_id: { tenantId, id } },
      data:
        change.status === 'INACTIVE'
          ? {
              status: CustomerStatus.INACTIVE,
              deactivatedAt: change.at,
              deactivatedByTenantUserId: change.byTenantUserId,
              deactivationReason: change.reason,
            }
          : {
              status: CustomerStatus.ACTIVE,
              deactivatedAt: null,
              deactivatedByTenantUserId: null,
              deactivationReason: null,
            },
      select: { id: true },
    });
  }

  async replaceConditions(
    tenantId: string,
    customerId: string,
    conditions: DrivingCondition[],
    actorTenantUserId: string,
  ) {
    await this.tx.client.customerDrivingCondition.deleteMany({
      where: {
        tenantId,
        customerId,
        type: { notIn: conditions.map((c) => c.type) },
      },
    });
    // Conditions are part of the customer's profile: mark it as changed.
    await this.tx.client.customer.update({
      where: { tenantId_id: { tenantId, id: customerId } },
      data: { updatedAt: new Date() },
      select: { id: true },
    });
    for (const { type, note } of conditions) {
      await this.tx.client.customerDrivingCondition.upsert({
        where: {
          tenantId_customerId_type: { tenantId, customerId, type },
        },
        create: {
          tenantId,
          customerId,
          type,
          note,
          createdByTenantUserId: actorTenantUserId,
        },
        update: { note },
        select: { id: true },
      });
    }
  }

  async findByIdentity(
    tenantId: string,
    query: IdentityQuery,
  ): Promise<CustomerSummary[]> {
    const where = identityWhere(tenantId, query);
    if (!where) return [];
    const rows = await this.tx.client.customer.findMany({
      where,
      select: SUMMARY_SELECT,
      orderBy: [{ customerNumber: 'asc' }],
      take: 20,
    });
    return rows.map(toSummary);
  }

  async findIdentityMatches(
    tenantId: string,
    query: IdentityQuery,
  ): Promise<IdentityMatch[]> {
    const where = identityWhere(tenantId, query);
    if (!where) return [];
    return this.tx.client.customer.findMany({
      where,
      select: {
        id: true,
        customerNumber: true,
        nicNumber: true,
        passportNumber: true,
        passportCountry: true,
      },
      orderBy: [{ customerNumber: 'asc' }],
      take: 20,
    });
  }

  async list(
    tenantId: string,
    filter: CustomerListFilter,
    page: { page: number; pageSize: number },
  ): Promise<{ items: CustomerSummary[]; total: number }> {
    const where: Prisma.CustomerWhereInput = {
      tenantId,
      AND: [
        ...(filter.status ? [{ status: filter.status }] : []),
        ...(filter.registeredBranchId
          ? [{ registeredBranchId: filter.registeredBranchId }]
          : []),
        ...searchWhere(filter.search),
      ],
    };
    const [rows, total] = await Promise.all([
      this.tx.client.customer.findMany({
        where,
        select: SUMMARY_SELECT,
        orderBy: sortOrder(filter.sort),
        skip: (page.page - 1) * page.pageSize,
        take: page.pageSize,
      }),
      this.tx.client.customer.count({ where }),
    ]);
    return { items: rows.map(toSummary), total };
  }
}

/** Exact NIC-key or passport matches within the tenant; null = no query. */
function identityWhere(
  tenantId: string,
  query: IdentityQuery,
): Prisma.CustomerWhereInput | null {
  const or: Prisma.CustomerWhereInput[] = [];
  if (query.nicKey) or.push({ nicKey: query.nicKey });
  if (query.passportNumber) {
    or.push({
      passportNumber: query.passportNumber,
      ...(query.passportCountry
        ? { passportCountry: query.passportCountry }
        : {}),
    });
  }
  return or.length === 0 ? null : { tenantId, OR: or };
}
