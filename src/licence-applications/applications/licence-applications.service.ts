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
  type ApplicationColorLabel,
  BranchStatus,
  LicenceApplicationStatus,
} from '../../generated/prisma/enums.js';
import type { PublishedConfiguration } from '../../platform/regulatory/published-configuration.js';
import { RegulatoryConfigReader } from '../../platform/regulatory/regulatory-config-reader.service.js';
import { TransactionManager } from '../../prisma/transaction-manager.js';
import { VehicleClassCatalogService } from '../../reference-data/vehicle-classes/vehicle-class-catalog.service.js';
import type { SignedUrl } from '../../storage/interfaces/object-storage.js';
import { StorageService } from '../../storage/storage.service.js';
import { TenantAuditAction } from '../../tenant/audit/common/tenant-audit-action.js';
import type { AuthenticatedTenantUser } from '../../tenant/auth/interfaces/authenticated-tenant-user.js';
import { viewerOf } from '../../tenant/branches/branch-access.service.js';
import {
  BRANCH_REPOSITORY,
  type BranchRepository,
} from '../../tenant/branches/interfaces/branch.repository.js';
import type { WorkingBranch } from '../../tenant/branches/interfaces/working-branch.js';
import { TenantPermission } from '../../tenant/permissions/tenant-permission.js';
import { tenantRoleHasPermissions } from '../../tenant/permissions/tenant-role-permissions.js';
import {
  TENANT_SEQUENCE_REPOSITORY,
  TenantSequenceKey,
  type TenantSequenceRepository,
} from '../../tenant/sequences/interfaces/tenant-sequence.repository.js';
import {
  ApplicationFinancesService,
  type ClosureInput,
  type FinancialView,
  type PackagePriceInput,
  type PaymentInput,
} from '../finances/application-finances.service.js';
import { summarize } from '../finances/domain/financial-ledger.js';
import type { LedgerEntryView } from '../finances/interfaces/application-finance.repository.js';
import { ApplicationDocumentsService } from '../documents/application-documents.service.js';
import { ApplicationEligibilityService } from '../eligibility/application-eligibility.service.js';
import {
  ApplicationStagesService,
  EXISTING_LICENCE_CHANGED,
} from '../stages/application-stages.service.js';
import { TheoryBookingsService } from '../theory-training/theory-bookings.service.js';
import { PracticalApplicationsService } from '../practical-training/practical-applications.service.js';
import { PracticalTestsService } from '../practical-tests/practical-tests.service.js';
import { LicenceIssuanceService } from '../licence-issuance/licence-issuance.service.js';
import { WrittenTestsService } from '../written-tests/written-tests.service.js';
import {
  ApplicationAccess,
  applicationNotFound,
  assertStatus,
  assertTenantPermission,
  branchClosed,
} from './application-access.service.js';
import {
  captureApplicantSnapshot,
  changedSnapshotFields,
} from './applicant-snapshot.js';
import {
  assertDmtLodgement,
  dmtBarcodeAlreadyUsed,
  type ExistingLicenceInput,
  normalizeClassCodes,
  normalizeDmtBarcode,
  parseExistingLicence,
  withColorLabel,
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
  /** Client-generated per form submission: a retry returns the same draft. */
  requestId: string;
  customerId: string;
  applicationTypeId: string;
  /** The version the form was built from (GET …/options → id). */
  expectedVersionId: string;
  vehicleClassCodes: string[];
  existingLicence?: ExistingLicenceInput | null;
  /** The agreed package price: required, never defaulted. */
  packagePrice: PackagePriceInput;
  /** Money actually received now (none = no payment row). */
  advancePayment?: PaymentInput | null;
}

/** Classes change only through class amendments (price confirmed). */
export interface UpdateDraftInput {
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
  /** Only for actors with APPLICATION_FINANCE_VIEW. */
  finances?: FinancialView;
  /** Create only (same visibility): the advance received at Step 2. */
  advancePayment?: LedgerEntryView | null;
}

export interface CloseApplicationInput extends ClosureInput {
  reason: string;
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
 * - it is saved with its agreed package price (and any advance) or not at
 *   all; money and class changes live in finances/ and amendments/;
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
    @Inject(BRANCH_REPOSITORY) private readonly branches: BranchRepository,
    private readonly classes: VehicleClassCatalogService,
    @Inject(TENANT_SEQUENCE_REPOSITORY)
    private readonly sequences: TenantSequenceRepository,
    private readonly access: ApplicationAccess,
    private readonly finances: ApplicationFinancesService,
    private readonly stages: ApplicationStagesService,
    private readonly eligibility: ApplicationEligibilityService,
    private readonly theoryBookings: TheoryBookingsService,
    private readonly practical: PracticalApplicationsService,
    private readonly practicalTests: PracticalTestsService,
    private readonly writtenTests: WrittenTestsService,
    private readonly issuance: LicenceIssuanceService,
    private readonly documents: ApplicationDocumentsService,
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
    const application = await this.access.readable(actor, id);
    const finances = tenantRoleHasPermissions(actor.role, [
      TenantPermission.APPLICATION_FINANCE_VIEW,
    ])
      ? await this.finances.viewOf(
          actor.tenantId,
          id,
          application.financialSequence,
        )
      : undefined;
    return {
      application,
      warnings: warningsOf(application),
      ...(finances ? { finances } : {}),
    };
  }

  /** The pinned configuration the application uses. */
  async configuration(
    actor: AuthenticatedTenantUser,
    id: string,
  ): Promise<PublishedConfiguration> {
    const application = await this.access.readable(actor, id);
    const version = await this.config.publishedVersion(application.version.id);
    if (!version) throw applicationNotFound();
    return version;
  }

  /** A short-lived signed URL for the snapshot photo. */
  async applicantPhotoUrl(
    actor: AuthenticatedTenantUser,
    id: string,
  ): Promise<SignedUrl> {
    const application = await this.access.readable(actor, id);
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
    const opening = this.finances.prepareOpening(
      actor,
      input.packagePrice,
      input.advancePayment,
    );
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
      // A retry after a lost response: the draft (and any advance) exists.
      const previous = await this.applications.findByCreationRequest(
        actor.tenantId,
        input.requestId,
      );
      if (previous) {
        if (previous.customerId !== customer.id) {
          throw new AppError(
            'CONFLICT',
            'REQUEST_ID_REUSED',
            'This request id was already used for a different request',
          );
        }
        return previous.id;
      }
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
      const vehicleClassIds = await this.access.requestedClassIds(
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
        creationRequestId: input.requestId,
        vehicleClassIds,
        snapshot: captureApplicantSnapshot(customer),
        capturedAt: now,
        existingLicence,
      });
      await this.access.record(actor, branch.id, created, meta, {
        action: TenantAuditAction.LICENCE_APPLICATION_CREATED,
        metadata: {
          applicationNumber,
          customerId: customer.id,
          applicationTypeCode: version.applicationType.code,
          versionNumber: version.versionNumber,
          vehicleClassCodes: codes,
        },
      });
      await this.finances.recordOpening(
        actor,
        { id: created, branchId: branch.id },
        opening,
        input.requestId,
        meta,
      );
      await this.stages.generate(actor.tenantId, created, version);
      await this.documents.generate(actor.tenantId, created, version);
      return created;
    });
    const result = await this.get(actor, id);
    if (!result.finances) return result;
    // Also on a retry: the receipt number staff need right away.
    return {
      ...result,
      advancePayment: await this.finances.openingPayment(
        actor.tenantId,
        id,
        input.requestId,
      ),
    };
  }

  /**
   * Draft-only edit of the recorded existing licence. Requested classes
   * change through class amendments (which confirm the package price).
   */
  async updateDraft(
    actor: AuthenticatedTenantUser,
    id: string,
    input: UpdateDraftInput,
    meta: RequestMeta,
  ): Promise<ApplicationResult> {
    await this.tx.run(async () => {
      const application = await this.access.lockWritable(actor, id);
      assertStatus(application, [LicenceApplicationStatus.DRAFT]);
      const version = await this.access.pinnedVersion(application);
      const sections: string[] = [];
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
      // DMT confirmations (e.g. add-heavy written test) rest on the held
      // classes: confirm again.
      const stagesReset = sections.includes('existingLicence')
        ? await this.stages.resetSharedConditionals(
            actor,
            id,
            EXISTING_LICENCE_CHANGED,
          )
        : 0;
      await this.applications.bumpRevision(actor.tenantId, id);
      await this.access.record(actor, application.branchId, id, meta, {
        action: TenantAuditAction.LICENCE_APPLICATION_UPDATED,
        metadata: { sections, stagesReset },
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
      const application = await this.access.lockWritable(actor, id);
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
      await this.access.record(actor, application.branchId, id, meta, {
        action: TenantAuditAction.LICENCE_APPLICATION_SNAPSHOT_REFRESHED,
        metadata: { fields },
      });
    });
    return this.get(actor, id);
  }

  /**
   * The DMT lodgement: the actual date the application was lodged (null
   * clears it; never in the future, may precede school registration) and
   * the barcode the DMT issued (undefined keeps it, null or blank clears it). Open
   * applications only; a barcode needs a date and is unique in the tenant.
   */
  async setDmtLodgement(
    actor: AuthenticatedTenantUser,
    id: string,
    input: { date: string | null; barcode?: string | null },
    meta: RequestMeta,
  ): Promise<ApplicationResult> {
    let date: Date | null = null;
    if (input.date !== null) {
      try {
        date = parseIsoDate(input.date);
      } catch {
        throw new AppError(
          'BAD_REQUEST',
          'INVALID_DATE',
          `Invalid calendar date: ${input.date}`,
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
    // A blank barcode (an emptied input) clears it, like null.
    const requested =
      input.barcode === undefined
        ? undefined
        : input.barcode === null || input.barcode.trim() === ''
          ? null
          : normalizeDmtBarcode(input.barcode);
    await this.tx.run(async () => {
      const application = await this.access.lockWritable(actor, id);
      assertStatus(application, OPEN_STATUSES);
      const previousDate = application.dmtApplicationDate;
      const previousBarcode = application.dmtBarcode;
      const barcode = requested === undefined ? previousBarcode : requested;
      assertDmtLodgement(date, barcode);
      const dateChanged =
        (previousDate?.getTime() ?? null) !== (date?.getTime() ?? null);
      const barcodeChanged = barcode !== previousBarcode;
      if (!dateChanged && !barcodeChanged) return;
      if (barcode !== null && barcodeChanged) {
        const holder = await this.applications.findByDmtBarcode(
          actor.tenantId,
          barcode,
          id,
        );
        if (holder) {
          const visible = await this.branches.findAccessible(
            viewerOf(actor),
            holder.branchId,
          );
          throw dmtBarcodeAlreadyUsed(
            visible ? holder.applicationNumber : null,
          );
        }
      }
      await this.applications.setDmtLodgement(
        actor.tenantId,
        id,
        date,
        barcode,
      );
      // Only the date feeds reviewed facts (DMT-date guidelines); the
      // barcode is an external reference.
      if (dateChanged) {
        await this.applications.bumpRevision(actor.tenantId, id);
        await this.access.record(actor, application.branchId, id, meta, {
          action: TenantAuditAction.LICENCE_APPLICATION_DMT_DATE_SET,
          metadata: {
            from: previousDate ? toIsoDate(previousDate) : null,
            to: date ? toIsoDate(date) : null,
          },
        });
      }
      if (barcodeChanged) {
        await this.access.record(actor, application.branchId, id, meta, {
          action: TenantAuditAction.LICENCE_APPLICATION_DMT_BARCODE_SET,
          metadata: { from: previousBarcode, to: barcode },
        });
      }
    });
    return this.get(actor, id);
  }

  /**
   * Selects or clears one colour label (internal metadata). Any status,
   * closed applications included; a closed branch refuses it like other
   * changes. Idempotent: a no-op changes and audits nothing. The row lock
   * serialises concurrent changes, so each one keeps the others' colours.
   * Labels feed no reviewed fact: the revision stays.
   */
  async setColorLabel(
    actor: AuthenticatedTenantUser,
    id: string,
    input: { color: ApplicationColorLabel; selected: boolean },
    meta: RequestMeta,
  ): Promise<ApplicationColorLabel[]> {
    return this.tx.run(async () => {
      const application = await this.access.lockWritable(actor, id);
      const from = application.labels;
      const to = withColorLabel(from, input.color, input.selected);
      if (to.length === from.length && to.every((c, i) => c === from[i])) {
        return to;
      }
      await this.applications.setLabels(actor.tenantId, id, to);
      await this.access.record(actor, application.branchId, id, meta, {
        action: TenantAuditAction.LICENCE_APPLICATION_LABEL_CHANGED,
        metadata: { color: input.color, selected: input.selected, from, to },
      });
      return to;
    });
  }

  /**
   * Front desk may discard a DRAFT; cancelling an activated (ACTIVE or
   * ON_HOLD) application needs APPLICATIONS_ADMIN.
   */
  cancel(
    actor: AuthenticatedTenantUser,
    id: string,
    input: CloseApplicationInput,
    meta: RequestMeta,
  ): Promise<ApplicationResult> {
    return this.close(
      actor,
      id,
      input,
      meta,
      LicenceApplicationStatus.CANCELLED,
    );
  }

  /** Closes an open application as abandoned (APPLICATIONS_ADMIN). */
  abandon(
    actor: AuthenticatedTenantUser,
    id: string,
    input: CloseApplicationInput,
    meta: RequestMeta,
  ): Promise<ApplicationResult> {
    return this.close(
      actor,
      id,
      input,
      meta,
      LicenceApplicationStatus.ABANDONED,
    );
  }

  /**
   * DRAFT → ACTIVE: school registration is complete. Needs an agreed
   * package price, a snapshot photo (for the Student Training ID) and a
   * current review of every guideline that requires one. NOT_MET results,
   * undetermined conditional stages and documents never block it. Locks the
   * applicant snapshot.
   */
  async activate(
    actor: AuthenticatedTenantUser,
    id: string,
    meta: RequestMeta,
  ): Promise<ApplicationResult> {
    await this.tx.run(async () => {
      const application = await this.access.lockWritable(actor, id);
      assertStatus(application, [LicenceApplicationStatus.DRAFT]);
      if (
        !summarize(await this.finances.position(actor.tenantId, id)).initialized
      ) {
        throw new AppError(
          'CONFLICT',
          'APPLICATION_PACKAGE_PRICE_REQUIRED',
          'Record the agreed package price before activating',
        );
      }
      const snapshot = await this.applications.findSnapshot(actor.tenantId, id);
      if (!snapshot?.photoFileId) {
        throw new AppError(
          'CONFLICT',
          'APPLICATION_SNAPSHOT_PHOTO_REQUIRED',
          'The applicant snapshot needs a photo: add one to the customer, then refresh the snapshot',
        );
      }
      const missing = await this.eligibility.missingAcknowledgements(
        actor.tenantId,
        {
          id,
          versionId: application.applicationTypeVersionId,
          dmtApplicationDate: application.dmtApplicationDate,
        },
      );
      if (missing.length > 0) {
        throw new AppError(
          'CONFLICT',
          'APPLICATION_ACKNOWLEDGEMENT_REQUIRED',
          'Review the guidelines before activating',
          {
            missing: missing.map((r) => ({
              ruleId: r.ruleId,
              code: r.rule.code,
              scopeKey: r.scopeKey,
              status: r.acknowledgement.status,
            })),
          },
        );
      }
      await this.applications.activate(actor.tenantId, id, this.clock.now());
      await this.access.record(actor, application.branchId, id, meta, {
        action: TenantAuditAction.LICENCE_APPLICATION_ACTIVATED,
        metadata: {},
      });
    });
    return this.get(actor, id);
  }

  /** ACTIVE → ON_HOLD, with the reason shown on the application. */
  async hold(
    actor: AuthenticatedTenantUser,
    id: string,
    rawReason: string,
    meta: RequestMeta,
  ): Promise<ApplicationResult> {
    const reason = rawReason.trim();
    if (!reason) {
      throw new AppError(
        'BAD_REQUEST',
        'REASON_REQUIRED',
        'Give a reason for putting the application on hold',
      );
    }
    await this.tx.run(async () => {
      const application = await this.access.lockWritable(actor, id);
      assertStatus(application, [LicenceApplicationStatus.ACTIVE]);
      await this.applications.setHold(actor.tenantId, id, {
        at: this.clock.now(),
        reason,
      });
      await this.access.record(actor, application.branchId, id, meta, {
        action: TenantAuditAction.LICENCE_APPLICATION_HELD,
        metadata: { reason },
      });
    });
    return this.get(actor, id);
  }

  /** ON_HOLD → ACTIVE. */
  async resume(
    actor: AuthenticatedTenantUser,
    id: string,
    meta: RequestMeta,
  ): Promise<ApplicationResult> {
    await this.tx.run(async () => {
      const application = await this.access.lockWritable(actor, id);
      assertStatus(application, [LicenceApplicationStatus.ON_HOLD]);
      await this.applications.setHold(actor.tenantId, id, null);
      await this.access.record(actor, application.branchId, id, meta, {
        action: TenantAuditAction.LICENCE_APPLICATION_RESUMED,
        metadata: {},
      });
    });
    return this.get(actor, id);
  }

  // -- helpers --------------------------------------------------------------

  private async close(
    actor: AuthenticatedTenantUser,
    id: string,
    input: CloseApplicationInput,
    meta: RequestMeta,
    status: 'CANCELLED' | 'ABANDONED',
  ): Promise<ApplicationResult> {
    const reason = input.reason.trim();
    if (!reason) {
      throw new AppError(
        'BAD_REQUEST',
        'REASON_REQUIRED',
        'Give a reason for closing the application',
      );
    }
    await this.tx.run(async () => {
      const application = await this.access.lockWritable(actor, id);
      assertStatus(application, OPEN_STATUSES);
      const needsAdmin =
        status === LicenceApplicationStatus.ABANDONED ||
        application.status !== LicenceApplicationStatus.DRAFT;
      if (needsAdmin) {
        assertTenantPermission(
          actor,
          TenantPermission.APPLICATIONS_ADMIN,
          'Only managers can close an activated application or mark it abandoned',
        );
      }
      // A recorded DMT endorsement is a licence actually issued: settle and
      // complete the case (or correct / void wrong evidence) instead.
      if (await this.issuance.recorded(actor.tenantId, id)) {
        throw new AppError(
          'CONFLICT',
          'LICENCE_ISSUANCE_RECORDED',
          'The DMT endorsement is recorded for this application: settle the balance and complete it, or void the evidence if it was entered in error',
        );
      }
      await this.terminate(actor, application, status, input, meta, {
        reason,
        requirePrice: false,
      });
    });
    return this.get(actor, id);
  }

  /**
   * The one terminal path (caller's transaction, application locked and its
   * own guards passed): open school work ends, the strict settlement is
   * enforced and snapshotted, the status becomes final and the slot of the
   * customer's open application is released.
   */
  async terminate(
    actor: AuthenticatedTenantUser,
    application: LockedApplication,
    status: 'CANCELLED' | 'ABANDONED' | 'COMPLETED',
    finance: ClosureInput,
    meta: RequestMeta,
    options: {
      reason: string | null;
      requirePrice: boolean;
      licenceIssuanceId?: string | null;
    },
  ): Promise<void> {
    const why = `Application ${status.toLowerCase()}`;
    // Outstanding theory bookings end with the case (shared sessions and
    // other applicants are untouched; attended history is kept).
    await this.theoryBookings.cancelOutstandingFor(
      actor,
      application,
      why,
      meta,
    );
    // Practical bookings too; refused while the applicant is driving.
    await this.practical.onApplicationClosing(actor, application, why, meta);
    // Planned official appointments end (sat exams awaiting a result and all
    // history stay). Completion refuses open appointments beforehand.
    await this.writtenTests.onApplicationClosing(actor, application, why, meta);
    await this.practicalTests.onApplicationClosing(
      actor,
      application,
      why,
      meta,
    );
    // Strict settlement: nothing stays owed (an inline waiver at most).
    await this.finances.recordClosure(
      actor,
      application,
      status,
      finance,
      meta,
      {
        licenceIssuanceId: options.licenceIssuanceId ?? null,
        requirePrice: options.requirePrice,
      },
    );
    await this.applications.finalize(actor.tenantId, application.id, {
      status,
      at: this.clock.now(),
      byTenantUserId: actor.id,
      reason: options.reason,
    });
    await this.access.record(
      actor,
      application.branchId,
      application.id,
      meta,
      {
        action:
          status === LicenceApplicationStatus.CANCELLED
            ? TenantAuditAction.LICENCE_APPLICATION_CANCELLED
            : status === LicenceApplicationStatus.ABANDONED
              ? TenantAuditAction.LICENCE_APPLICATION_ABANDONED
              : TenantAuditAction.LICENCE_APPLICATION_COMPLETED,
        metadata: {
          reason: options.reason,
          previousStatus: application.status,
          ...(options.licenceIssuanceId
            ? { licenceIssuanceId: options.licenceIssuanceId }
            : {}),
        },
      },
    );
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
