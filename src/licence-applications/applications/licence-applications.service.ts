import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../common/clock/clock.js';
import { AppError } from '../../common/errors/app-error.js';
import type { RequestMeta } from '../../common/http/request-meta.js';
import {
  businessToday,
  parseIsoDate,
  toIsoDate,
} from '../../common/time/calendar-date.js';
import { CustomersService } from '../../customers/customers.service.js';
import {
  BranchStatus,
  LicenceApplicationStatus,
} from '../../generated/prisma/enums.js';
import type { PublishedConfiguration } from '../../platform/regulatory/published-configuration.js';
import { RegulatoryConfigReader } from '../../platform/regulatory/regulatory-config-reader.service.js';
import { TransactionManager } from '../../prisma/transaction-manager.js';
import { VehicleClassCatalogService } from '../../reference-data/vehicle-classes/vehicle-class-catalog.service.js';
import type { SignedUrl } from '../../storage/interfaces/object-storage.js';
import { StorageService } from '../../storage/storage.service.js';
import {
  TenantAuditAction,
  TenantAuditTarget,
} from '../../tenant/audit/common/tenant-audit-action.js';
import { TenantAuditService } from '../../tenant/audit/tenant-audit.service.js';
import type { AuthenticatedTenantUser } from '../../tenant/auth/interfaces/authenticated-tenant-user.js';
import { viewerOf } from '../../tenant/branches/branch-access.service.js';
import {
  BRANCH_REPOSITORY,
  type BranchRepository,
} from '../../tenant/branches/interfaces/branch.repository.js';
import type { WorkingBranch } from '../../tenant/branches/interfaces/working-branch.js';
import { BranchCapabilityService } from '../../tenant/branches/profile/branch-capability.service.js';
import { TenantPermission } from '../../tenant/permissions/tenant-permission.js';
import { tenantRoleHasPermissions } from '../../tenant/permissions/tenant-role-permissions.js';
import {
  TENANT_SEQUENCE_REPOSITORY,
  TenantSequenceKey,
  type TenantSequenceRepository,
} from '../../tenant/sequences/interfaces/tenant-sequence.repository.js';
import {
  captureApplicantSnapshot,
  changedSnapshotFields,
} from './applicant-snapshot.js';
import {
  type ExistingLicenceInput,
  normalizeClassCodes,
  parseExistingLicence,
  resolveRequestedClasses,
} from './application-rules.js';
import {
  type ApplicationListFilter,
  type ExistingLicenceData,
  LICENCE_APPLICATION_REPOSITORY,
  type LicenceApplicationDetails,
  type LicenceApplicationRepository,
  type LicenceApplicationSummary,
  type LockedApplication,
  OPEN_STATUSES,
} from './interfaces/licence-application.repository.js';

export interface CreateApplicationInput {
  customerId: string;
  applicationTypeId: string;
  /** The version the form was built from (GET …/options → id). */
  expectedVersionId: string;
  vehicleClassCodes: string[];
  existingLicence?: ExistingLicenceInput | null;
}

export interface UpdateDraftInput {
  vehicleClassCodes?: string[];
  /** null removes the recorded licence. */
  existingLicence?: ExistingLicenceInput | null;
}

export interface ApplicationWarning {
  code: 'REQUESTED_CLASS_ALREADY_HELD';
  message: string;
  vehicleClassCodes: string[];
}

export interface ApplicationResult {
  application: LicenceApplicationDetails;
  warnings: ApplicationWarning[];
}

export type ApplicationListQuery = Omit<ApplicationListFilter, 'branchId'> & {
  page: number;
  pageSize: number;
};

/**
 * Licence application core (Chunk 9B). Invariants:
 * - an application belongs to one branch (set from X-Branch-Id at creation)
 *   and one ACTIVE customer; a customer has at most one open application in
 *   the tenant (row lock + partial unique index);
 * - it is pinned to the version in force at creation; requested classes must
 *   be allowed by that version and served by the branch;
 * - the applicant snapshot changes only by explicit refresh while DRAFT;
 * - routes by id use the application's own branch (never X-Branch-Id):
 *   reads need access to it, writes also need it ACTIVE;
 * - every change is audited in the same transaction.
 *
 * Lock order (avoid deadlocks): branch → customer when creating; application
 * → customer on an existing application. Never lock an application after
 * its customer.
 */
@Injectable()
export class LicenceApplicationsService {
  constructor(
    @Inject(LICENCE_APPLICATION_REPOSITORY)
    private readonly applications: LicenceApplicationRepository,
    private readonly customers: CustomersService,
    private readonly config: RegulatoryConfigReader,
    private readonly capability: BranchCapabilityService,
    @Inject(BRANCH_REPOSITORY) private readonly branches: BranchRepository,
    private readonly classes: VehicleClassCatalogService,
    @Inject(TENANT_SEQUENCE_REPOSITORY)
    private readonly sequences: TenantSequenceRepository,
    private readonly audit: TenantAuditService,
    private readonly storage: StorageService,
    private readonly tx: TransactionManager,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  // -- reads ----------------------------------------------------------------

  list(
    actor: AuthenticatedTenantUser,
    branch: WorkingBranch,
    query: ApplicationListQuery,
  ): Promise<{ items: LicenceApplicationSummary[]; total: number }> {
    const { page, pageSize, ...filter } = query;
    return this.applications.list(
      actor.tenantId,
      {
        ...filter,
        branchId: branch.id,
        vehicleClassCode: filter.vehicleClassCode?.trim().toUpperCase(),
      },
      { page, pageSize },
    );
  }

  async get(
    actor: AuthenticatedTenantUser,
    id: string,
  ): Promise<ApplicationResult> {
    const application = await this.readable(actor, id);
    return { application, warnings: warningsOf(application) };
  }

  /** The pinned configuration the application uses. */
  async configuration(
    actor: AuthenticatedTenantUser,
    id: string,
  ): Promise<PublishedConfiguration> {
    const application = await this.readable(actor, id);
    const version = await this.config.publishedVersion(application.version.id);
    if (!version) throw applicationNotFound();
    return version;
  }

  /** A short-lived signed URL for the snapshot photo. */
  async applicantPhotoUrl(
    actor: AuthenticatedTenantUser,
    id: string,
  ): Promise<SignedUrl> {
    const application = await this.readable(actor, id);
    const fileId = application.applicantSnapshot.photoFileId;
    if (!fileId) {
      throw new AppError(
        'NOT_FOUND',
        'APPLICANT_PHOTO_NOT_SET',
        'The applicant snapshot has no photo',
      );
    }
    return this.storage.signedUrl(actor.tenantId, fileId, 'inline');
  }

  /** The customer's applications in branches the actor can access. */
  async customerHistory(
    actor: AuthenticatedTenantUser,
    customerId: string,
  ): Promise<LicenceApplicationSummary[]> {
    await this.customers.get(actor, customerId);
    const branches = await this.branches.listAccessible(viewerOf(actor), {
      includeClosed: true,
    });
    return this.applications.listForCustomer(
      actor.tenantId,
      customerId,
      branches.map((b) => b.id),
    );
  }

  // -- writes ---------------------------------------------------------------

  async create(
    actor: AuthenticatedTenantUser,
    branch: WorkingBranch,
    input: CreateApplicationInput,
    meta: RequestMeta,
  ): Promise<ApplicationResult> {
    const codes = normalizeClassCodes(input.vehicleClassCodes);
    const id = await this.tx.run(async () => {
      // Serialises with closing the branch (which refuses while it has open
      // applications).
      const locked = await this.branches.lockAccessible(
        viewerOf(actor),
        branch.id,
      );
      if (locked?.status !== BranchStatus.ACTIVE) throw branchClosed();
      // Serialises with deactivation and with other creates for the customer.
      const customer = await this.customers.lockForApplication(
        actor.tenantId,
        input.customerId,
      );
      const now = this.clock.now();
      const version = await this.config.applicableVersion(
        input.applicationTypeId,
        now,
      );
      if (!version) {
        throw new AppError(
          'NOT_FOUND',
          'APPLICATION_TYPE_NOT_AVAILABLE',
          'This application type is not available for new applications',
        );
      }
      if (version.id !== input.expectedVersionId) {
        throw new AppError(
          'CONFLICT',
          'APPLICATION_TYPE_VERSION_STALE',
          'The configuration for this application type has changed; review the updated requirements',
          { currentVersionId: version.id },
        );
      }
      const vehicleClassIds = await this.requestedClassIds(
        actor.tenantId,
        branch.id,
        version,
        codes,
        [],
      );
      const existingLicence = await this.existingLicenceOf(
        version,
        input.existingLicence,
        customer.dateOfBirth,
        now,
      );
      await this.assertNoOpenApplication(actor, customer.id);
      const sequence = await this.sequences.next(
        actor.tenantId,
        TenantSequenceKey.LICENCE_APPLICATION,
      );
      const applicationNumber = formatApplicationNumber(sequence);
      const created = await this.applications.create({
        tenantId: actor.tenantId,
        branchId: branch.id,
        customerId: customer.id,
        applicationTypeVersionId: version.id,
        applicationNumber,
        scanIdentifier: randomUUID(),
        createdByTenantUserId: actor.id,
        vehicleClassIds,
        snapshot: captureApplicantSnapshot(customer),
        capturedAt: now,
        existingLicence,
      });
      await this.record(actor, branch.id, created, meta, {
        action: TenantAuditAction.LICENCE_APPLICATION_CREATED,
        metadata: {
          applicationNumber,
          customerId: customer.id,
          applicationTypeCode: version.applicationType.code,
          versionNumber: version.versionNumber,
          vehicleClassCodes: codes,
        },
      });
      return created;
    });
    return this.get(actor, id);
  }

  /** Draft-only edits of the requested classes and existing licence. */
  async updateDraft(
    actor: AuthenticatedTenantUser,
    id: string,
    input: UpdateDraftInput,
    meta: RequestMeta,
  ): Promise<ApplicationResult> {
    const codes =
      input.vehicleClassCodes !== undefined
        ? normalizeClassCodes(input.vehicleClassCodes)
        : undefined;
    await this.tx.run(async () => {
      const application = await this.lockWritable(actor, id);
      assertStatus(application, [LicenceApplicationStatus.DRAFT]);
      const version = await this.pinnedVersion(application);
      const sections: string[] = [];
      if (codes) {
        const current = await this.applications.vehicleClassIds(
          actor.tenantId,
          id,
        );
        const next = await this.requestedClassIds(
          actor.tenantId,
          application.branchId,
          version,
          codes,
          current,
        );
        if (!sameSet(current, next)) {
          await this.applications.replaceVehicleClasses(
            actor.tenantId,
            id,
            next,
          );
          sections.push('vehicleClasses');
        }
      }
      if (input.existingLicence !== undefined) {
        const snapshot = (await this.applications.findSnapshot(
          actor.tenantId,
          id,
        ))!;
        const licence = await this.existingLicenceOf(
          version,
          input.existingLicence,
          snapshot.dateOfBirth,
          this.clock.now(),
        );
        const current = await this.applications.findExistingLicence(
          actor.tenantId,
          id,
        );
        if (!sameExistingLicence(current, licence)) {
          await this.applications.replaceExistingLicence(
            actor.tenantId,
            id,
            licence,
          );
          sections.push('existingLicence');
        }
      }
      if (sections.length === 0) return;
      await this.applications.bumpRevision(actor.tenantId, id);
      await this.record(actor, application.branchId, id, meta, {
        action: TenantAuditAction.LICENCE_APPLICATION_UPDATED,
        metadata: { sections },
      });
    });
    return this.get(actor, id);
  }

  /** Re-captures the applicant details from the customer (DRAFT only). */
  async refreshApplicantSnapshot(
    actor: AuthenticatedTenantUser,
    id: string,
    meta: RequestMeta,
  ): Promise<ApplicationResult> {
    await this.tx.run(async () => {
      const application = await this.lockWritable(actor, id);
      assertStatus(application, [LicenceApplicationStatus.DRAFT]);
      const customer = await this.customers.lockForApplication(
        actor.tenantId,
        application.customerId,
      );
      const before = (await this.applications.findSnapshot(
        actor.tenantId,
        id,
      ))!;
      const after = captureApplicantSnapshot(customer);
      const fields = changedSnapshotFields(before, after);
      // Re-stamp even when nothing relevant changed (e.g. only the blood
      // group was edited): the "customer changed" hint is then answered.
      await this.applications.replaceSnapshot(
        actor.tenantId,
        id,
        after,
        this.clock.now(),
      );
      if (fields.length === 0) return;
      await this.applications.bumpRevision(actor.tenantId, id);
      await this.record(actor, application.branchId, id, meta, {
        action: TenantAuditAction.LICENCE_APPLICATION_SNAPSHOT_REFRESHED,
        metadata: { fields },
      });
    });
    return this.get(actor, id);
  }

  /**
   * The actual date the application was lodged with the DMT (null clears
   * it). Never in the future; it may precede school registration.
   */
  async setDmtApplicationDate(
    actor: AuthenticatedTenantUser,
    id: string,
    value: string | null,
    meta: RequestMeta,
  ): Promise<ApplicationResult> {
    let date: Date | null = null;
    if (value !== null) {
      try {
        date = parseIsoDate(value);
      } catch {
        throw new AppError(
          'BAD_REQUEST',
          'INVALID_DATE',
          `Invalid calendar date: ${value}`,
        );
      }
    }
    if (date && date > businessToday(this.clock.now())) {
      throw new AppError(
        'BAD_REQUEST',
        'DMT_APPLICATION_DATE_IN_FUTURE',
        'The DMT application date cannot be in the future',
      );
    }
    await this.tx.run(async () => {
      const application = await this.lockWritable(actor, id);
      assertStatus(application, OPEN_STATUSES);
      const previous = application.dmtApplicationDate;
      if ((previous?.getTime() ?? null) === (date?.getTime() ?? null)) return;
      await this.applications.setDmtApplicationDate(actor.tenantId, id, date);
      await this.applications.bumpRevision(actor.tenantId, id);
      await this.record(actor, application.branchId, id, meta, {
        action: TenantAuditAction.LICENCE_APPLICATION_DMT_DATE_SET,
        metadata: {
          from: previous ? toIsoDate(previous) : null,
          to: date ? toIsoDate(date) : null,
        },
      });
    });
    return this.get(actor, id);
  }

  /**
   * Front desk may discard a DRAFT; cancelling an activated (ACTIVE or
   * ON_HOLD) application needs APPLICATIONS_ADMIN.
   */
  cancel(
    actor: AuthenticatedTenantUser,
    id: string,
    reason: string,
    meta: RequestMeta,
  ): Promise<ApplicationResult> {
    return this.close(
      actor,
      id,
      reason,
      meta,
      LicenceApplicationStatus.CANCELLED,
    );
  }

  /** Closes an open application as abandoned (APPLICATIONS_ADMIN). */
  abandon(
    actor: AuthenticatedTenantUser,
    id: string,
    reason: string,
    meta: RequestMeta,
  ): Promise<ApplicationResult> {
    return this.close(
      actor,
      id,
      reason,
      meta,
      LicenceApplicationStatus.ABANDONED,
    );
  }

  // -- helpers --------------------------------------------------------------

  private async close(
    actor: AuthenticatedTenantUser,
    id: string,
    rawReason: string,
    meta: RequestMeta,
    status: 'CANCELLED' | 'ABANDONED',
  ): Promise<ApplicationResult> {
    const reason = rawReason.trim();
    if (!reason) {
      throw new AppError(
        'BAD_REQUEST',
        'REASON_REQUIRED',
        'Give a reason for closing the application',
      );
    }
    await this.tx.run(async () => {
      const application = await this.lockWritable(actor, id);
      assertStatus(application, OPEN_STATUSES);
      const needsAdmin =
        status === LicenceApplicationStatus.ABANDONED ||
        application.status !== LicenceApplicationStatus.DRAFT;
      if (
        needsAdmin &&
        !tenantRoleHasPermissions(actor.role, [
          TenantPermission.APPLICATIONS_ADMIN,
        ])
      ) {
        throw new AppError(
          'FORBIDDEN',
          'TENANT_PERMISSION_DENIED',
          'Only managers can close an activated application or mark it abandoned',
        );
      }
      await this.applications.finalize(actor.tenantId, id, {
        status,
        at: this.clock.now(),
        byTenantUserId: actor.id,
        reason,
      });
      await this.record(actor, application.branchId, id, meta, {
        action:
          status === LicenceApplicationStatus.CANCELLED
            ? TenantAuditAction.LICENCE_APPLICATION_CANCELLED
            : TenantAuditAction.LICENCE_APPLICATION_ABANDONED,
        metadata: { reason, previousStatus: application.status },
      });
    });
    return this.get(actor, id);
  }

  /** Outside transactions: the detail read loads several relations. */
  private async readable(
    actor: AuthenticatedTenantUser,
    id: string,
  ): Promise<LicenceApplicationDetails> {
    const application = await this.applications.findDetails(actor.tenantId, id);
    if (
      !application ||
      !(await this.branches.findAccessible(
        viewerOf(actor),
        application.branch.id,
      ))
    ) {
      throw applicationNotFound();
    }
    return application;
  }

  private async lockWritable(
    actor: AuthenticatedTenantUser,
    id: string,
  ): Promise<LockedApplication> {
    const application = await this.applications.lock(actor.tenantId, id);
    if (!application) throw applicationNotFound();
    const branch = await this.branches.findAccessible(
      viewerOf(actor),
      application.branchId,
    );
    if (!branch) throw applicationNotFound();
    if (branch.status !== BranchStatus.ACTIVE) throw branchClosed();
    return application;
  }

  private async pinnedVersion(
    application: LockedApplication,
  ): Promise<PublishedConfiguration> {
    const version = await this.config.publishedVersion(
      application.applicationTypeVersionId,
    );
    if (!version) throw new Error('Pinned regulatory version missing');
    return version;
  }

  /**
   * Allowed by the pinned version; newly added classes must be served by the
   * branch (dropping an offering only affects new work, so classes already
   * on the application stay valid).
   */
  private async requestedClassIds(
    tenantId: string,
    branchId: string,
    version: PublishedConfiguration,
    codes: string[],
    currentIds: string[],
  ): Promise<string[]> {
    const blockers = await this.capability.blockersForClasses(
      tenantId,
      branchId,
      version.vehicleClasses
        .map((c) => c.id)
        .filter((classId) => !currentIds.includes(classId)),
    );
    return resolveRequestedClasses(codes, version.vehicleClasses, blockers);
  }

  private async existingLicenceOf(
    version: PublishedConfiguration,
    input: ExistingLicenceInput | null | undefined,
    dateOfBirth: Date,
    now: Date,
  ): Promise<ExistingLicenceData | null> {
    if (input === null || input === undefined) return null;
    if (!version.collectsExistingLicence) {
      throw new AppError(
        'BAD_REQUEST',
        'EXISTING_LICENCE_NOT_APPLICABLE',
        'This application type does not record an existing licence',
      );
    }
    const parsed = parseExistingLicence(input, businessToday(now), dateOfBirth);
    const resolved = await this.classes.resolveCodes(
      parsed.classes.map((c) => c.vehicleClassCode),
    );
    const idOf = new Map(resolved.map((c) => [c.code, c.id]));
    return {
      licenceNumber: parsed.licenceNumber,
      currentCardIssuedAt: parsed.currentCardIssuedAt,
      expiresAt: parsed.expiresAt,
      classes: parsed.classes.map((c) => ({
        vehicleClassId: idOf.get(c.vehicleClassCode)!,
        firstObtainedAt: c.firstObtainedAt,
      })),
    };
  }

  /**
   * One open application per customer. The conflict names the existing case
   * only when the actor can access its branch.
   */
  private async assertNoOpenApplication(
    actor: AuthenticatedTenantUser,
    customerId: string,
  ): Promise<void> {
    const open = await this.applications.findOpenForCustomer(
      actor.tenantId,
      customerId,
    );
    if (!open) return;
    const visible = await this.branches.findAccessible(
      viewerOf(actor),
      open.branchId,
    );
    throw new AppError(
      'CONFLICT',
      'CUSTOMER_HAS_OPEN_APPLICATION',
      'This customer already has an open licence application',
      visible
        ? {
            applicationId: open.id,
            applicationNumber: open.applicationNumber,
            status: open.status,
          }
        : undefined,
    );
  }

  private record(
    actor: AuthenticatedTenantUser,
    branchId: string,
    applicationId: string,
    meta: RequestMeta,
    entry: { action: TenantAuditAction; metadata: Record<string, unknown> },
  ): Promise<void> {
    return this.audit.record({
      tenantId: actor.tenantId,
      actorTenantUserId: actor.id,
      target: {
        type: TenantAuditTarget.LICENCE_APPLICATION,
        id: applicationId,
      },
      branchId,
      meta,
      ...entry,
    });
  }
}

export function formatApplicationNumber(sequence: number): string {
  return `LA-${String(sequence).padStart(6, '0')}`;
}

/** Advisory notes about an application (never block anything). */
export function warningsOf(
  application: LicenceApplicationDetails,
): ApplicationWarning[] {
  const held = new Set(
    (application.existingLicence?.classes ?? []).map(
      (c) => c.vehicleClass.code,
    ),
  );
  const alreadyHeld = application.vehicleClasses
    .map((c) => c.vehicleClass.code)
    .filter((code) => held.has(code));
  return alreadyHeld.length > 0
    ? [
        {
          code: 'REQUESTED_CLASS_ALREADY_HELD',
          message: `The existing licence already lists ${alreadyHeld.join(', ')}; review the requested classes`,
          vehicleClassCodes: alreadyHeld,
        },
      ]
    : [];
}

function assertStatus(
  application: LockedApplication,
  allowed: readonly LicenceApplicationStatus[],
): void {
  if (!allowed.includes(application.status)) {
    throw new AppError(
      'CONFLICT',
      'INVALID_APPLICATION_TRANSITION',
      `Not possible while the application is ${application.status}`,
      { status: application.status },
    );
  }
}

/** Same recorded licence (classes in any order). */
function sameExistingLicence(
  a: ExistingLicenceData | null,
  b: ExistingLicenceData | null,
): boolean {
  if (!a || !b) return a === b;
  const day = (d: Date | null) => d?.getTime() ?? null;
  const classes = (l: ExistingLicenceData) =>
    l.classes
      .map((c) => `${c.vehicleClassId}:${day(c.firstObtainedAt)}`)
      .sort()
      .join(',');
  return (
    a.licenceNumber === b.licenceNumber &&
    day(a.currentCardIssuedAt) === day(b.currentCardIssuedAt) &&
    day(a.expiresAt) === day(b.expiresAt) &&
    classes(a) === classes(b)
  );
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((v) => b.includes(v));
}

function branchClosed(): AppError {
  return new AppError(
    'CONFLICT',
    'BRANCH_CLOSED',
    'The application belongs to a closed branch; it can be viewed but not changed',
  );
}

function applicationNotFound(): AppError {
  return new AppError(
    'NOT_FOUND',
    'APPLICATION_NOT_FOUND',
    'Licence application not found',
  );
}
