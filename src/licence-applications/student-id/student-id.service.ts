import { Inject, Injectable } from '@nestjs/common';
import { AppError } from '../../common/errors/app-error.js';
import type { RequestMeta } from '../../common/http/request-meta.js';
import { ApplicationVehicleClassStatus } from '../../generated/prisma/enums.js';
import type { SignedUrl } from '../../storage/interfaces/object-storage.js';
import { StorageService } from '../../storage/storage.service.js';
import { TenantAuditAction } from '../../tenant/audit/common/tenant-audit-action.js';
import type { AuthenticatedTenantUser } from '../../tenant/auth/interfaces/authenticated-tenant-user.js';
import type { WorkingBranch } from '../../tenant/branches/interfaces/working-branch.js';
import {
  TENANT_CONTEXT_REPOSITORY,
  type TenantContextRepository,
} from '../../tenant/context/interfaces/tenant-context.repository.js';
import {
  ApplicationAccess,
  applicationNotFound,
} from '../applications/application-access.service.js';
import {
  type ApplicationScanView,
  LICENCE_APPLICATION_REPOSITORY,
  type LicenceApplicationRepository,
  type ScanLookup,
} from '../applications/interfaces/licence-application.repository.js';
import { formatScanCode, parseScanCode } from './domain/scan-code.js';

export interface StudentIdCard {
  school: { displayName: string; dsCode: string };
  issuingBranch: { name: string };
  applicant: { nameWithInitials: string; lastName: string; otherNames: string };
  photo: SignedUrl | null;
  applicationNumber: string;
  applicationType: { code: string; name: string };
  vehicleClasses: { code: string; name: string }[];
  registeredAt: Date;
  activatedAt: Date | null;
  qrPayload: string;
}

export interface ScanResult {
  application: ApplicationScanView;
  photo: SignedUrl | null;
}

/**
 * The Student Training ID: card data for printing and the lookup by its QR
 * (or the application number on it). The QR identifies the application, not
 * the customer, and is a lookup key, never a credential: every lookup goes
 * through normal authentication, permissions and branch scope. Identification
 * only: nothing here changes the application.
 */
@Injectable()
export class StudentIdService {
  constructor(
    private readonly access: ApplicationAccess,
    @Inject(LICENCE_APPLICATION_REPOSITORY)
    private readonly applications: LicenceApplicationRepository,
    @Inject(TENANT_CONTEXT_REPOSITORY)
    private readonly tenants: TenantContextRepository,
    private readonly storage: StorageService,
  ) {}

  /**
   * Card data in any status (drafts included: the card is a lookup key and
   * the status shows when it's scanned). Applicant details come from the
   * snapshot, never the live customer. Each print is audited.
   */
  async card(
    actor: AuthenticatedTenantUser,
    id: string,
    meta: RequestMeta,
  ): Promise<StudentIdCard> {
    const application = await this.access.readable(actor, id);
    const tenant = await this.tenants.findById(actor.tenantId);
    if (!tenant) throw applicationNotFound();
    const snapshot = application.applicantSnapshot;
    const photo = await this.photoUrl(actor.tenantId, snapshot.photoFileId);
    await this.access.record(actor, application.branch.id, id, meta, {
      action: TenantAuditAction.LICENCE_APPLICATION_STUDENT_ID_PRINTED,
      metadata: { applicationNumber: application.applicationNumber },
    });
    return {
      school: { displayName: tenant.displayName, dsCode: tenant.dsCode },
      issuingBranch: { name: application.branch.name },
      applicant: {
        nameWithInitials: snapshot.nameWithInitials,
        lastName: snapshot.lastName,
        otherNames: snapshot.otherNames,
      },
      photo,
      applicationNumber: application.applicationNumber,
      applicationType: {
        code: application.version.applicationType.code,
        name: application.version.applicationType.name,
      },
      // Current classes: a reprint after an amendment shows the new set,
      // with the same QR.
      vehicleClasses: application.vehicleClasses
        .filter((c) => c.status === ApplicationVehicleClassStatus.ACTIVE)
        .map((c) => ({ code: c.vehicleClass.code, name: c.vehicleClass.name })),
      registeredAt: application.createdAt,
      activatedAt: application.activatedAt,
      qrPayload: formatScanCode(application.scanIdentifier),
    };
  }

  /**
   * Finds the application by its QR or number in the working branch only.
   * Unknown codes and other schools' or branches' cases get the same 404.
   * Any status is returned with its status; future training actions check
   * suitability themselves.
   */
  async scan(
    actor: AuthenticatedTenantUser,
    branch: WorkingBranch,
    input: { code?: string; applicationNumber?: string },
  ): Promise<ScanResult> {
    const application = await this.applications.findScanView(
      actor.tenantId,
      branch.id,
      lookupOf(input),
    );
    if (!application) throw applicationNotFound();
    return {
      application,
      photo: await this.photoUrl(
        actor.tenantId,
        application.applicant.photoFileId,
      ),
    };
  }

  private photoUrl(
    tenantId: string,
    fileId: string | null,
  ): Promise<SignedUrl | null> {
    return fileId
      ? this.storage.signedUrl(tenantId, fileId, 'inline')
      : Promise.resolve(null);
  }
}

const APPLICATION_NUMBER = /^LA-\d{6,}$/;

function lookupOf(input: {
  code?: string;
  applicationNumber?: string;
}): ScanLookup {
  const hasCode = input.code !== undefined;
  if (hasCode === (input.applicationNumber !== undefined)) {
    throw new AppError(
      'BAD_REQUEST',
      'VALIDATION_FAILED',
      'Send either the scanned code or the application number',
    );
  }
  if (hasCode) {
    const scanIdentifier = parseScanCode(input.code!);
    if (!scanIdentifier) {
      throw new AppError(
        'BAD_REQUEST',
        'SCAN_CODE_INVALID',
        'This is not a Student Training ID code',
      );
    }
    return { scanIdentifier };
  }
  // "LA000123" (hyphen omitted, as the list search allows) means LA-000123.
  const applicationNumber = input
    .applicationNumber!.trim()
    .toUpperCase()
    .replace(/^LA(?=\d)/, 'LA-');
  if (!APPLICATION_NUMBER.test(applicationNumber)) {
    throw new AppError(
      'BAD_REQUEST',
      'VALIDATION_FAILED',
      'Application numbers look like LA-000123',
    );
  }
  return { applicationNumber };
}
