import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../common/clock/clock.js';
import { AppError } from '../common/errors/app-error.js';
import type { RequestMeta } from '../common/http/request-meta.js';
import { normalizePassport } from '../common/text/passport.js';
import { parseNic } from '../common/text/sri-lanka.js';
import {
  businessToday,
  ISO_DATE_PATTERN,
  toIsoDate,
} from '../common/time/calendar-date.js';
import {
  CustomerStatus,
  StoredFilePurpose,
} from '../generated/prisma/enums.js';
import { TransactionManager } from '../prisma/transaction-manager.js';
import type { SignedUrl } from '../storage/interfaces/object-storage.js';
import { StorageService } from '../storage/storage.service.js';
import type { AuthenticatedTenantUser } from '../tenant/auth/interfaces/authenticated-tenant-user.js';
import {
  TenantAuditAction,
  TenantAuditTarget,
} from '../tenant/audit/common/tenant-audit-action.js';
import { TenantAuditService } from '../tenant/audit/tenant-audit.service.js';
import type { WorkingBranch } from '../tenant/branches/interfaces/working-branch.js';
import {
  TENANT_SEQUENCE_REPOSITORY,
  TenantSequenceKey,
  type TenantSequenceRepository,
} from '../tenant/sequences/interfaces/tenant-sequence.repository.js';
import {
  type CustomerWarning,
  diffConditions,
  formatCustomerNumber,
  type IdentityInput,
  invalidIdentity,
  maskIdentifier,
  nicTaken,
  nicWarnings,
  normalizeConditions,
  passportTaken,
  requiresSpecialDrivingAssessment,
  resolveIdentity,
} from './customer-identity.js';
import {
  CUSTOMER_REPOSITORY,
  type Customer,
  type CustomerChange,
  type CustomerIdentity,
  type CustomerListFilter,
  type CustomerProfile,
  type CustomerRepository,
  type CustomerSort,
  type CustomerSummary,
  type DrivingCondition,
  type IdentityMatch,
  type LockedCustomer,
} from './interfaces/customer.repository.js';

/** Profile as typed; `dateOfBirth` is "YYYY-MM-DD". */
export type CustomerProfileInput = Omit<CustomerProfile, 'dateOfBirth'> & {
  dateOfBirth: string;
};

type OptionalProfileField =
  | 'heightCm'
  | 'bloodGroup'
  | 'email'
  | 'addressLine2'
  | 'postalCode'
  | 'nationality'
  | 'preferredLanguage';

export type CreateCustomerInput = Omit<
  CustomerProfileInput,
  OptionalProfileField
> &
  Partial<Pick<CustomerProfileInput, OptionalProfileField>> &
  IdentityInput & { drivingConditions?: DrivingConditionInput[] };

export interface DrivingConditionInput {
  type: DrivingCondition['type'];
  note?: string | null;
}

/** Undefined = unchanged; null clears an optional field. */
export type UpdateCustomerInput = Partial<CustomerProfileInput> & IdentityInput;

export interface CustomerResult {
  customer: Customer;
  warnings: CustomerWarning[];
}

export interface CustomerListQuery {
  scope: 'BRANCH' | 'SCHOOL';
  /** With scope SCHOOL only. */
  registeredBranchId?: string;
  status: CustomerStatus | 'ALL';
  search?: string;
  sort: CustomerSort;
  page: number;
  pageSize: number;
}

export interface IdentityLookup {
  nic: { number: string; dateOfBirth: string | null; gender: string } | null;
  passportNumber: string | null;
  matches: CustomerSummary[];
}

const EARLIEST_BIRTH_DATE = '1900-01-01';

/** Fields whose before/after values are safe to keep in the audit log. */
const AUDITED_VALUES = new Set<keyof CustomerProfile>([
  'lastName',
  'otherNames',
  'nameWithInitials',
  'city',
  'district',
  'nationality',
  'preferredLanguage',
]);

const PROFILE_FIELDS: readonly (keyof CustomerProfile)[] = [
  'lastName',
  'otherNames',
  'nameWithInitials',
  'dateOfBirth',
  'gender',
  'heightCm',
  'bloodGroup',
  'phone',
  'email',
  'addressLine1',
  'addressLine2',
  'city',
  'district',
  'postalCode',
  'nationality',
  'preferredLanguage',
];

/**
 * Customer core. Customers are school-wide (any branch may open and serve
 * them); the registering branch is history, not ownership. Rules:
 * - at least one identity; NIC compared on its canonical 12-digit key,
 *   passports per issuing country; both unique per tenant;
 * - NIC/birth-date/gender mismatches are warnings, never blockers;
 * - INACTIVE customers are read-only until reactivated, but identity lookup
 *   still finds them so they are not registered twice;
 * - every change locks the customer row and is audited in the same
 *   transaction; identity values are masked in the audit log.
 */
@Injectable()
export class CustomersService {
  constructor(
    @Inject(CUSTOMER_REPOSITORY) private readonly customers: CustomerRepository,
    @Inject(TENANT_SEQUENCE_REPOSITORY)
    private readonly sequences: TenantSequenceRepository,
    private readonly audit: TenantAuditService,
    private readonly storage: StorageService,
    private readonly tx: TransactionManager,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  list(
    actor: AuthenticatedTenantUser,
    branch: WorkingBranch,
    query: CustomerListQuery,
  ): Promise<{ items: CustomerSummary[]; total: number }> {
    if (query.scope === 'BRANCH' && query.registeredBranchId) {
      throw new AppError(
        'BAD_REQUEST',
        'INVALID_CUSTOMER_FILTER',
        'registeredBranchId can only be used with scope=SCHOOL',
      );
    }
    const filter: CustomerListFilter = {
      status: query.status === 'ALL' ? undefined : query.status,
      registeredBranchId:
        query.scope === 'BRANCH' ? branch.id : query.registeredBranchId,
      search: query.search,
      sort: query.sort,
    };
    return this.customers.list(actor.tenantId, filter, query);
  }

  /**
   * Exact identity lookup across the whole school (any status). The value is
   * tried as a NIC and as a passport number; partial values never match.
   */
  async lookup(
    actor: AuthenticatedTenantUser,
    identity: string,
    passportCountry?: string,
  ): Promise<IdentityLookup> {
    const nic = parseNic(identity);
    const passportNumber = normalizePassport(identity);
    if (!nic && !passportNumber) {
      throw invalidIdentity('Enter a full NIC or passport number');
    }
    const matches = await this.customers.findByIdentity(actor.tenantId, {
      nicKey: nic?.key,
      passportNumber: passportNumber ?? undefined,
      passportCountry,
    });
    return {
      nic: nic
        ? {
            number: nic.display,
            dateOfBirth: nic.birthDate,
            gender: nic.gender,
          }
        : null,
      passportNumber,
      matches,
    };
  }

  async get(actor: AuthenticatedTenantUser, id: string): Promise<Customer> {
    const customer = await this.customers.findById(actor.tenantId, id);
    if (!customer) throw customerNotFound();
    return customer;
  }

  async create(
    actor: AuthenticatedTenantUser,
    branch: WorkingBranch,
    input: CreateCustomerInput,
    meta: RequestMeta,
  ): Promise<CustomerResult> {
    const identity = resolveIdentity(null, input);
    const profile = this.profileOf(input);
    const conditions = normalizeConditions(input.drivingConditions ?? []);
    const id = await this.withDuplicateDetails(
      actor.tenantId,
      () => identity,
      () =>
        this.tx.run(async () => {
          await this.assertIdentityFree(actor.tenantId, identity);
          const sequence = await this.sequences.next(
            actor.tenantId,
            TenantSequenceKey.CUSTOMER,
          );
          const customerNumber = formatCustomerNumber(sequence);
          const created = await this.customers.create({
            ...profile,
            ...identity,
            tenantId: actor.tenantId,
            registeredBranchId: branch.id,
            customerNumber,
            createdByTenantUserId: actor.id,
            drivingConditions: conditions,
          });
          await this.audited(actor, created, branch.id, meta, {
            action: TenantAuditAction.CUSTOMER_CREATED,
            metadata: {
              customerNumber,
              identities: [
                ...(identity.nicKey ? ['NIC'] : []),
                ...(identity.passportNumber ? ['PASSPORT'] : []),
              ],
              conditionTypes: conditions.map((c) => c.type),
            },
          });
          return created;
        }),
    );
    return this.result(actor, id);
  }

  async update(
    actor: AuthenticatedTenantUser,
    id: string,
    input: UpdateCustomerInput,
    meta: RequestMeta,
  ): Promise<CustomerResult> {
    const profileChange = this.profileChangeOf(input);
    let resolved: CustomerIdentity | null = null;
    const run = () =>
      this.tx.run(async () => {
        const current = await this.lockEditable(actor, id);
        const identity = resolveIdentity(current, input);
        resolved = identity;
        const identityChanged =
          identity.nicKey !== current.nicKey ||
          identity.nicNumber !== current.nicNumber ||
          identity.passportNumber !== current.passportNumber ||
          identity.passportCountry !== current.passportCountry;
        const changedFields = PROFILE_FIELDS.filter(
          (field) =>
            profileChange[field] !== undefined &&
            !sameValue(profileChange[field], current[field]),
        );
        if (!identityChanged && changedFields.length === 0) return;

        if (identityChanged) {
          await this.assertIdentityFree(actor.tenantId, identity, id);
        }
        const change: CustomerChange = {};
        for (const field of changedFields) {
          (change as Record<string, unknown>)[field] = profileChange[field];
        }
        if (identityChanged) Object.assign(change, identity);
        await this.customers.update(actor.tenantId, id, change);

        if (changedFields.length > 0) {
          await this.audited(actor, id, null, meta, {
            action: TenantAuditAction.CUSTOMER_UPDATED,
            metadata: {
              changedFields,
              changes: Object.fromEntries(
                changedFields
                  .filter((f) => AUDITED_VALUES.has(f))
                  .map((f) => [f, { from: current[f], to: profileChange[f] }]),
              ),
            },
          });
        }
        if (identityChanged) {
          await this.audited(actor, id, null, meta, {
            action: TenantAuditAction.CUSTOMER_IDENTITY_CHANGED,
            metadata: identityAudit(current, identity),
          });
        }
      });
    await this.withDuplicateDetails(actor.tenantId, () => resolved, run, id);
    return this.result(actor, id);
  }

  async replaceConditions(
    actor: AuthenticatedTenantUser,
    id: string,
    input: DrivingConditionInput[],
    meta: RequestMeta,
  ): Promise<Customer> {
    const conditions = normalizeConditions(input);
    await this.tx.run(async () => {
      const current = await this.lockEditable(actor, id);
      const changes = diffConditions(current.drivingConditions, conditions);
      if (
        changes.added.length +
          changes.removed.length +
          changes.noteChanged.length ===
        0
      ) {
        return;
      }
      await this.customers.replaceConditions(
        actor.tenantId,
        id,
        conditions,
        actor.id,
      );
      const before = requiresSpecialDrivingAssessment(
        current.drivingConditions,
      );
      const after = requiresSpecialDrivingAssessment(conditions);
      await this.audited(actor, id, null, meta, {
        action: TenantAuditAction.CUSTOMER_DRIVING_CONDITIONS_CHANGED,
        metadata: {
          ...changes,
          ...(before !== after
            ? {
                requiresSpecialDrivingAssessment: { from: before, to: after },
              }
            : {}),
        },
      });
    });
    return this.get(actor, id);
  }

  async deactivate(
    actor: AuthenticatedTenantUser,
    id: string,
    reason: string,
    meta: RequestMeta,
  ): Promise<Customer> {
    const why = reason.trim();
    if (!why) {
      throw new AppError(
        'BAD_REQUEST',
        'REASON_REQUIRED',
        'Give a reason for deactivating the customer',
      );
    }
    await this.tx.run(async () => {
      const current = await this.lock(actor, id);
      if (current.status === CustomerStatus.INACTIVE) {
        throw new AppError(
          'CONFLICT',
          'CUSTOMER_ALREADY_INACTIVE',
          'The customer is already inactive',
        );
      }
      if (await this.customers.hasOpenLicenceApplication(actor.tenantId, id)) {
        throw new AppError(
          'CONFLICT',
          'CUSTOMER_HAS_OPEN_APPLICATION',
          'Close the customer’s open licence application before deactivating them',
        );
      }
      await this.customers.setStatus(actor.tenantId, id, {
        status: 'INACTIVE',
        at: this.clock.now(),
        byTenantUserId: actor.id,
        reason: why,
      });
      await this.audited(actor, id, null, meta, {
        action: TenantAuditAction.CUSTOMER_DEACTIVATED,
        metadata: { reason: why },
      });
    });
    return this.get(actor, id);
  }

  async reactivate(
    actor: AuthenticatedTenantUser,
    id: string,
    meta: RequestMeta,
  ): Promise<Customer> {
    await this.tx.run(async () => {
      const current = await this.lock(actor, id);
      if (current.status !== CustomerStatus.INACTIVE) {
        throw new AppError(
          'CONFLICT',
          'CUSTOMER_NOT_INACTIVE',
          'Only inactive customers can be reactivated',
        );
      }
      await this.customers.setStatus(actor.tenantId, id, { status: 'ACTIVE' });
      await this.audited(actor, id, null, meta, {
        action: TenantAuditAction.CUSTOMER_REACTIVATED,
        metadata: { previousReason: current.deactivationReason },
      });
    });
    return this.get(actor, id);
  }

  /**
   * Sets or replaces the current profile photo with a freshly uploaded file.
   * The previous file is left untouched (immutable; future applicant
   * snapshots may reference it). Storage checks run before the transaction.
   */
  async setProfilePhoto(
    actor: AuthenticatedTenantUser,
    id: string,
    fileId: string,
    meta: RequestMeta,
  ): Promise<Customer> {
    await this.editable(actor, id);
    await this.storage.attach(
      actor.tenantId,
      fileId,
      StoredFilePurpose.CUSTOMER_PHOTO,
      (verified) =>
        this.tx.run(async () => {
          const current = await this.lockEditable(actor, id);
          await this.storage.markAvailable(actor.tenantId, verified);
          await this.customers.setProfilePhoto(actor.tenantId, id, fileId);
          const previousFileId = current.profilePhotoFileId;
          await this.audited(actor, id, null, meta, {
            action: previousFileId
              ? TenantAuditAction.CUSTOMER_PROFILE_PHOTO_CHANGED
              : TenantAuditAction.CUSTOMER_PROFILE_PHOTO_SET,
            metadata: { fileId, previousFileId },
          });
        }),
    );
    return this.get(actor, id);
  }

  /** Clears the current photo; the file itself is kept. */
  async removeProfilePhoto(
    actor: AuthenticatedTenantUser,
    id: string,
    meta: RequestMeta,
  ): Promise<Customer> {
    await this.tx.run(async () => {
      const current = await this.lockEditable(actor, id);
      if (!current.profilePhotoFileId) throw profilePhotoNotSet('CONFLICT');
      await this.customers.setProfilePhoto(actor.tenantId, id, null);
      await this.audited(actor, id, null, meta, {
        action: TenantAuditAction.CUSTOMER_PROFILE_PHOTO_REMOVED,
        metadata: { previousFileId: current.profilePhotoFileId },
      });
    });
    return this.get(actor, id);
  }

  /**
   * Locks an ACTIVE customer for a licence-application change (call inside
   * the caller's transaction). Serialises with deactivation, so a customer
   * can't be deactivated while an application for them is being opened.
   */
  async lockForApplication(
    tenantId: string,
    id: string,
  ): Promise<LockedCustomer> {
    const customer = await this.customers.lockById(tenantId, id);
    if (!customer) throw customerNotFound();
    if (customer.status === CustomerStatus.INACTIVE) {
      throw new AppError(
        'CONFLICT',
        'CUSTOMER_INACTIVE',
        'Reactivate the customer before opening an application',
      );
    }
    return customer;
  }

  /** A short-lived signed URL to show the current photo (inline). */
  async profilePhotoUrl(
    actor: AuthenticatedTenantUser,
    id: string,
  ): Promise<SignedUrl> {
    const customer = await this.get(actor, id);
    if (!customer.profilePhoto) throw profilePhotoNotSet('NOT_FOUND');
    return this.storage.signedUrl(
      actor.tenantId,
      customer.profilePhoto.fileId,
      'inline',
    );
  }

  /** Early, lock-free check so storage is not touched for a bad customer. */
  private async editable(
    actor: AuthenticatedTenantUser,
    id: string,
  ): Promise<void> {
    const customer = await this.get(actor, id);
    if (customer.status === CustomerStatus.INACTIVE) throw customerInactive();
  }

  private async result(
    actor: AuthenticatedTenantUser,
    id: string,
  ): Promise<CustomerResult> {
    const customer = await this.get(actor, id);
    return {
      customer,
      warnings: nicWarnings(
        customer.nicNumber,
        customer.dateOfBirth,
        customer.gender,
      ),
    };
  }

  private async lock(
    actor: AuthenticatedTenantUser,
    id: string,
  ): Promise<LockedCustomer> {
    const customer = await this.customers.lockById(actor.tenantId, id);
    if (!customer) throw customerNotFound();
    return customer;
  }

  private async lockEditable(
    actor: AuthenticatedTenantUser,
    id: string,
  ): Promise<LockedCustomer> {
    const customer = await this.lock(actor, id);
    if (customer.status === CustomerStatus.INACTIVE) throw customerInactive();
    return customer;
  }

  /** Duplicate errors name the existing customer (same tenant only). */
  private async assertIdentityFree(
    tenantId: string,
    identity: CustomerIdentity,
    excludeId?: string,
  ): Promise<void> {
    const matches = (
      await this.customers.findIdentityMatches(tenantId, {
        nicKey: identity.nicKey ?? undefined,
        passportNumber: identity.passportNumber ?? undefined,
        passportCountry: identity.passportCountry ?? undefined,
      })
    ).filter((m) => m.id !== excludeId);
    const details = (m: IdentityMatch) => ({
      customerId: m.id,
      customerNumber: m.customerNumber,
    });
    const byNic = identity.nicKey
      ? matches.find(
          (m) => m.nicNumber && parseNic(m.nicNumber)?.key === identity.nicKey,
        )
      : undefined;
    if (byNic) throw nicTaken(details(byNic));
    const byPassport = matches.find(
      (m) =>
        m.passportNumber === identity.passportNumber &&
        m.passportCountry === identity.passportCountry,
    );
    if (byPassport) throw passportTaken(details(byPassport));
  }

  /**
   * A concurrent create can still hit the unique index; once the other
   * transaction has committed, name its customer in the error too.
   */
  private async withDuplicateDetails<T>(
    tenantId: string,
    identity: () => CustomerIdentity | null,
    work: () => Promise<T>,
    excludeId?: string,
  ): Promise<T> {
    try {
      return await work();
    } catch (error) {
      const wanted = identity();
      if (
        wanted &&
        error instanceof AppError &&
        !error.details &&
        (error.code === 'CUSTOMER_NIC_ALREADY_EXISTS' ||
          error.code === 'CUSTOMER_PASSPORT_ALREADY_EXISTS')
      ) {
        await this.assertIdentityFree(tenantId, wanted, excludeId);
      }
      throw error;
    }
  }

  /** A complete profile: omitted optional fields are null, nationality LK. */
  private profileOf(input: CreateCustomerInput): CustomerProfile {
    return {
      heightCm: null,
      bloodGroup: null,
      email: null,
      addressLine2: null,
      postalCode: null,
      nationality: 'LK',
      preferredLanguage: null,
      ...this.profileChangeOf(input),
    } as CustomerProfile;
  }

  /** Picks profile fields only; parses the birth date. */
  private profileChangeOf(
    input: Partial<CustomerProfileInput>,
  ): Partial<CustomerProfile> {
    const change: Partial<CustomerProfile> = {};
    for (const field of PROFILE_FIELDS) {
      const value = input[field];
      if (value === undefined) continue;
      (change as Record<string, unknown>)[field] =
        field === 'dateOfBirth' ? this.dateOfBirth(value as string) : value;
    }
    return change;
  }

  private dateOfBirth(value: string): Date {
    const date = new Date(`${value}T00:00:00.000Z`);
    if (
      !ISO_DATE_PATTERN.test(value) ||
      Number.isNaN(date.getTime()) ||
      toIsoDate(date) !== value ||
      value < EARLIEST_BIRTH_DATE ||
      date > businessToday(this.clock.now())
    ) {
      throw new AppError(
        'BAD_REQUEST',
        'INVALID_DATE_OF_BIRTH',
        'Enter a real date of birth that is not in the future',
      );
    }
    return date;
  }

  private audited(
    actor: AuthenticatedTenantUser,
    customerId: string,
    /** The registering branch on create; null for school-wide changes. */
    branchId: string | null,
    meta: RequestMeta,
    entry: { action: TenantAuditAction; metadata: Record<string, unknown> },
  ): Promise<void> {
    return this.audit.record({
      tenantId: actor.tenantId,
      actorTenantUserId: actor.id,
      action: entry.action,
      target: { type: TenantAuditTarget.CUSTOMER, id: customerId },
      branchId,
      metadata: entry.metadata,
      meta,
    });
  }
}

function customerInactive(): AppError {
  return new AppError(
    'CONFLICT',
    'CUSTOMER_INACTIVE',
    'Reactivate the customer before changing their details',
  );
}

function profilePhotoNotSet(kind: 'CONFLICT' | 'NOT_FOUND'): AppError {
  return new AppError(
    kind,
    'PROFILE_PHOTO_NOT_SET',
    'The customer has no profile photo',
  );
}

function customerNotFound(): AppError {
  return new AppError('NOT_FOUND', 'CUSTOMER_NOT_FOUND', 'Customer not found');
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a instanceof Date && b instanceof Date) {
    return a.getTime() === b.getTime();
  }
  return a === b;
}

function identityAudit(
  before: CustomerIdentity,
  after: CustomerIdentity,
): Record<string, unknown> {
  const metadata: Record<string, unknown> = {};
  if (before.nicNumber !== after.nicNumber) {
    metadata.nic = {
      from: maskIdentifier(before.nicNumber),
      to: maskIdentifier(after.nicNumber),
    };
  }
  if (
    before.passportNumber !== after.passportNumber ||
    before.passportCountry !== after.passportCountry
  ) {
    metadata.passport = {
      from: maskIdentifier(before.passportNumber),
      to: maskIdentifier(after.passportNumber),
      fromCountry: before.passportCountry,
      toCountry: after.passportCountry,
    };
  }
  return metadata;
}
