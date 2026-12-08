import { Inject, Injectable } from '@nestjs/common';
import { AppError } from '../../common/errors/app-error.js';
import type { RequestMeta } from '../../common/http/request-meta.js';
import {
  BranchStatus,
  type LicenceApplicationStatus,
} from '../../generated/prisma/enums.js';
import type { PublishedConfiguration } from '../../platform/regulatory/published-configuration.js';
import { RegulatoryConfigReader } from '../../platform/regulatory/regulatory-config-reader.service.js';
import {
  type TenantAuditAction,
  TenantAuditTarget,
} from '../../tenant/audit/common/tenant-audit-action.js';
import { TenantAuditService } from '../../tenant/audit/tenant-audit.service.js';
import type { AuthenticatedTenantUser } from '../../tenant/auth/interfaces/authenticated-tenant-user.js';
import { viewerOf } from '../../tenant/branches/branch-access.service.js';
import {
  BRANCH_REPOSITORY,
  type BranchRepository,
} from '../../tenant/branches/interfaces/branch.repository.js';
import { BranchCapabilityService } from '../../tenant/branches/profile/branch-capability.service.js';
import type { TenantPermission } from '../../tenant/permissions/tenant-permission.js';
import { tenantRoleHasPermissions } from '../../tenant/permissions/tenant-role-permissions.js';
import { resolveRequestedClasses } from './application-rules.js';
import {
  LICENCE_APPLICATION_REPOSITORY,
  type LicenceApplicationDetails,
  type LicenceApplicationRepository,
  type LockedApplication,
} from './interfaces/licence-application.repository.js';

/**
 * How every use case on an existing application reaches it (core, finances,
 * class amendments): routes by id use the application's own branch, never
 * X-Branch-Id. Reads need access to that branch (closed branches included);
 * writes also need it ACTIVE. Inaccessible applications are 404, so other
 * branches' cases can't be probed.
 */
@Injectable()
export class ApplicationAccess {
  constructor(
    @Inject(LICENCE_APPLICATION_REPOSITORY)
    private readonly applications: LicenceApplicationRepository,
    @Inject(BRANCH_REPOSITORY) private readonly branches: BranchRepository,
    private readonly config: RegulatoryConfigReader,
    private readonly capability: BranchCapabilityService,
    private readonly audit: TenantAuditService,
  ) {}

  /** Outside transactions: the detail read loads several relations. */
  async readable(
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

  /** Locks the application (inside a transaction) for a change. */
  async lockWritable(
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

  async pinnedVersion(
    application: LockedApplication,
  ): Promise<PublishedConfiguration> {
    const version = await this.config.publishedVersion(
      application.applicationTypeVersionId,
    );
    if (!version) throw new Error('Pinned regulatory version missing');
    return version;
  }

  /**
   * Vehicle class ids for the codes: allowed by the pinned version; classes
   * not in `currentIds` must also be served by the branch now (dropping an
   * offering only affects new work, so classes already on the application
   * stay valid).
   */
  async requestedClassIds(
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

  /** Audits a change to the application (same transaction as the change). */
  record(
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

/** Permission checks that depend on the request (not just the route). */
export function assertTenantPermission(
  actor: AuthenticatedTenantUser,
  permission: TenantPermission,
  message: string,
): void {
  if (!tenantRoleHasPermissions(actor.role, [permission])) {
    throw new AppError('FORBIDDEN', 'TENANT_PERMISSION_DENIED', message);
  }
}

export function assertStatus(
  application: { status: LicenceApplicationStatus },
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

export function branchClosed(): AppError {
  return new AppError(
    'CONFLICT',
    'BRANCH_CLOSED',
    'The application belongs to a closed branch; it can be viewed but not changed',
  );
}

export function applicationNotFound(): AppError {
  return new AppError(
    'NOT_FOUND',
    'APPLICATION_NOT_FOUND',
    'Licence application not found',
  );
}
