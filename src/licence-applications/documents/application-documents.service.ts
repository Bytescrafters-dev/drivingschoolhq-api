import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../common/clock/clock.js';
import { AppError } from '../../common/errors/app-error.js';
import type { RequestMeta } from '../../common/http/request-meta.js';
import {
  ApplicationDocumentEventKind,
  StoredFilePurpose,
} from '../../generated/prisma/enums.js';
import type { PublishedConfiguration } from '../../platform/regulatory/published-configuration.js';
import { TransactionManager } from '../../prisma/transaction-manager.js';
import type { SignedUrl } from '../../storage/interfaces/object-storage.js';
import {
  StorageService,
  type VerifiedUpload,
} from '../../storage/storage.service.js';
import { TenantAuditAction } from '../../tenant/audit/common/tenant-audit-action.js';
import type { AuthenticatedTenantUser } from '../../tenant/auth/interfaces/authenticated-tenant-user.js';
import {
  ApplicationAccess,
  assertStatus,
} from '../applications/application-access.service.js';
import {
  type LockedApplication,
  OPEN_STATUSES,
} from '../applications/interfaces/licence-application.repository.js';
import {
  APPLICATION_DOCUMENT_REPOSITORY,
  type ApplicationDocumentRepository,
  type DocumentRow,
  type DocumentView,
} from './interfaces/application-document.repository.js';

export type CollectionInput =
  | { collected: true; notes?: string | null }
  | { collected: false; reason: string };

export interface ExtraDocumentInput {
  label: string;
  instructions?: string | null;
}

/**
 * An application's document checklist (Chunk 9E). Collection is the
 * business fact (who, when, notes); a scan is optional evidence and never
 * changes it. Nothing here gates activation or any other workflow. Closed
 * applications are read-only. Scans are immutable stored files: replacing or
 * removing one keeps the old file (still referenced by the history).
 */
@Injectable()
export class ApplicationDocumentsService {
  constructor(
    @Inject(APPLICATION_DOCUMENT_REPOSITORY)
    private readonly documents: ApplicationDocumentRepository,
    private readonly access: ApplicationAccess,
    private readonly storage: StorageService,
    private readonly tx: TransactionManager,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async list(
    actor: AuthenticatedTenantUser,
    id: string,
  ): Promise<DocumentView[]> {
    await this.access.readable(actor, id);
    return this.documents.listViews(actor.tenantId, id);
  }

  /** The checklist of a new application (caller's transaction). */
  async generate(
    tenantId: string,
    applicationId: string,
    version: PublishedConfiguration,
  ): Promise<void> {
    await this.documents.createMissing(
      tenantId,
      applicationId,
      version.documentRequirements.map((r) => ({
        documentRequirementId: r.id,
        documentTypeId: r.documentType.id,
        label: r.label,
        instructions: r.instructions,
        isRequired: r.isRequired,
        sortOrder: r.sortOrder,
        addedByTenantUserId: null,
      })),
    );
  }

  /** Marks an item collected (notes optional) or not (reason required). */
  async setCollection(
    actor: AuthenticatedTenantUser,
    id: string,
    documentId: string,
    input: CollectionInput,
    meta: RequestMeta,
  ): Promise<DocumentView[]> {
    const text = input.collected
      ? input.notes?.trim() || null
      : input.reason.trim();
    if (!input.collected && !text) {
      throw new AppError(
        'BAD_REQUEST',
        'REASON_REQUIRED',
        'Give a reason for unmarking the document',
      );
    }
    await this.tx.run(async () => {
      const { application, document } = await this.lockItem(
        actor,
        id,
        documentId,
      );
      // Already in that state: nothing changes. Who and when stay those of
      // the actual collection (to change its note, unmark and mark again).
      if ((document.collectedAt !== null) === input.collected) return;
      await this.documents.setCollection(
        actor.tenantId,
        id,
        documentId,
        input.collected
          ? { at: this.clock.now(), byTenantUserId: actor.id, notes: text }
          : null,
      );
      const kind = input.collected
        ? ApplicationDocumentEventKind.COLLECTED
        : ApplicationDocumentEventKind.UNCOLLECTED;
      await this.documents.addEvent({
        tenantId: actor.tenantId,
        applicationId: id,
        documentId,
        kind,
        notes: text,
        actorTenantUserId: actor.id,
      });
      await this.access.record(actor, application.branchId, id, meta, {
        action: input.collected
          ? TenantAuditAction.LICENCE_APPLICATION_DOCUMENT_COLLECTED
          : TenantAuditAction.LICENCE_APPLICATION_DOCUMENT_UNCOLLECTED,
        // Free text stays in the item history, not the audit log.
        metadata: { documentId, label: document.label },
      });
    });
    return this.documents.listViews(actor.tenantId, id);
  }

  /**
   * Attaches (or replaces) the item's scan with a fresh upload. The storage
   * check runs before the transaction; the previous file is kept.
   */
  async attachFile(
    actor: AuthenticatedTenantUser,
    id: string,
    documentId: string,
    fileId: string,
    meta: RequestMeta,
  ): Promise<DocumentView[]> {
    // Fail fast before copying the upload (access, status, item).
    await this.tx.run(() => this.lockItem(actor, id, documentId));
    await this.storage.attach(
      actor.tenantId,
      fileId,
      StoredFilePurpose.APPLICATION_DOCUMENT,
      (verified) =>
        this.tx.run(async () => {
          const { application, document } = await this.lockItem(
            actor,
            id,
            documentId,
          );
          await this.attachWithinTransaction(
            actor,
            application,
            document,
            verified,
            meta,
          );
        }),
    );
    return this.documents.listViews(actor.tenantId, id);
  }

  /** Detaches the scan; the file and collection status are kept. */
  async removeFile(
    actor: AuthenticatedTenantUser,
    id: string,
    documentId: string,
    meta: RequestMeta,
  ): Promise<DocumentView[]> {
    await this.tx.run(async () => {
      const { application, document } = await this.lockItem(
        actor,
        id,
        documentId,
      );
      if (!document.fileId) throw noFile('CONFLICT');
      await this.documents.setFile(actor.tenantId, id, documentId, null);
      await this.documents.addEvent({
        tenantId: actor.tenantId,
        applicationId: id,
        documentId,
        kind: ApplicationDocumentEventKind.FILE_REMOVED,
        fileId: document.fileId,
        actorTenantUserId: actor.id,
      });
      await this.access.record(actor, application.branchId, id, meta, {
        action: TenantAuditAction.LICENCE_APPLICATION_DOCUMENT_FILE_REMOVED,
        metadata: {
          documentId,
          label: document.label,
          fileId: document.fileId,
        },
      });
    });
    return this.documents.listViews(actor.tenantId, id);
  }

  /** A short-lived signed URL of the item's scan (viewed inline). */
  async fileUrl(
    actor: AuthenticatedTenantUser,
    id: string,
    documentId: string,
    meta: RequestMeta,
  ): Promise<SignedUrl> {
    const application = await this.access.readable(actor, id);
    const document = (await this.documents.list(actor.tenantId, id)).find(
      (d) => d.id === documentId,
    );
    if (!document) throw documentNotFound();
    if (!document.fileId) throw noFile('NOT_FOUND');
    const url = await this.storage.signedUrl(
      actor.tenantId,
      document.fileId,
      'inline',
    );
    await this.access.record(actor, application.branch.id, id, meta, {
      action: TenantAuditAction.LICENCE_APPLICATION_DOCUMENT_FILE_VIEWED,
      metadata: { documentId, fileId: document.fileId },
    });
    return url;
  }

  /** An optional, application-specific item (e.g. a police report). */
  async addExtra(
    actor: AuthenticatedTenantUser,
    id: string,
    input: ExtraDocumentInput,
    meta: RequestMeta,
  ): Promise<DocumentView[]> {
    const label = input.label.trim();
    if (!label) {
      throw new AppError(
        'BAD_REQUEST',
        'DOCUMENT_LABEL_REQUIRED',
        'Name the document',
      );
    }
    await this.tx.run(async () => {
      const application = await this.lockOpen(actor, id);
      const existing = await this.documents.list(actor.tenantId, id);
      const documentId = await this.documents.create(actor.tenantId, id, {
        documentRequirementId: null,
        documentTypeId: null,
        label,
        instructions: input.instructions?.trim() || null,
        isRequired: false,
        sortOrder: Math.max(0, ...existing.map((d) => d.sortOrder)) + 1,
        addedByTenantUserId: actor.id,
      });
      await this.documents.addEvent({
        tenantId: actor.tenantId,
        applicationId: id,
        documentId,
        kind: ApplicationDocumentEventKind.ADDED,
        actorTenantUserId: actor.id,
      });
      await this.access.record(actor, application.branchId, id, meta, {
        action: TenantAuditAction.LICENCE_APPLICATION_DOCUMENT_ADDED,
        metadata: { documentId, label },
      });
    });
    return this.documents.listViews(actor.tenantId, id);
  }

  /** Archives an extra item (generated ones can't be removed). */
  async removeExtra(
    actor: AuthenticatedTenantUser,
    id: string,
    documentId: string,
    rawReason: string,
    meta: RequestMeta,
  ): Promise<DocumentView[]> {
    const reason = rawReason.trim();
    if (!reason) {
      throw new AppError(
        'BAD_REQUEST',
        'REASON_REQUIRED',
        'Give a reason for removing the document',
      );
    }
    await this.tx.run(async () => {
      const { application, document } = await this.lockItem(
        actor,
        id,
        documentId,
      );
      if (document.documentRequirementId !== null) {
        throw new AppError(
          'CONFLICT',
          'DOCUMENT_NOT_REMOVABLE',
          'Only documents added for this application can be removed',
        );
      }
      await this.documents.markRemoved(actor.tenantId, id, documentId, {
        at: this.clock.now(),
        byTenantUserId: actor.id,
        reason,
      });
      await this.documents.addEvent({
        tenantId: actor.tenantId,
        applicationId: id,
        documentId,
        kind: ApplicationDocumentEventKind.REMOVED,
        notes: reason,
        actorTenantUserId: actor.id,
      });
      await this.access.record(actor, application.branchId, id, meta, {
        action: TenantAuditAction.LICENCE_APPLICATION_DOCUMENT_REMOVED,
        metadata: { documentId, label: document.label },
      });
    });
    return this.documents.listViews(actor.tenantId, id);
  }

  // -- used by other application modules (e.g. medical) ------------------------

  /**
   * The current checklist item generated for a configured document type
   * (e.g. MEDICAL_CERTIFICATE), found by the pinned requirement's type code,
   * never by label. Null when the version doesn't configure it. Inside the
   * caller's transaction, with the application locked.
   */
  async configuredItem(
    application: LockedApplication,
    documentTypeCode: string,
  ): Promise<DocumentRow | null> {
    const version = await this.access.pinnedVersion(application);
    const requirement = version.documentRequirements.find(
      (r) => r.documentType.code === documentTypeCode,
    );
    if (!requirement) return null;
    const document = (
      await this.documents.list(application.tenantId, application.id)
    ).find((d) => d.documentRequirementId === requirement.id);
    return document && !document.removedAt ? document : null;
  }

  /**
   * Marks the item collected (inside the caller's transaction). Already
   * collected: nothing changes, as with the checklist action.
   */
  async collectWithinTransaction(
    actor: AuthenticatedTenantUser,
    application: LockedApplication,
    document: DocumentRow,
    notes: string | null,
    meta: RequestMeta,
  ): Promise<void> {
    if (document.collectedAt !== null) return;
    await this.documents.setCollection(
      actor.tenantId,
      application.id,
      document.id,
      { at: this.clock.now(), byTenantUserId: actor.id, notes },
    );
    await this.documents.addEvent({
      tenantId: actor.tenantId,
      applicationId: application.id,
      documentId: document.id,
      kind: ApplicationDocumentEventKind.COLLECTED,
      notes,
      actorTenantUserId: actor.id,
    });
    await this.access.record(
      actor,
      application.branchId,
      application.id,
      meta,
      {
        action: TenantAuditAction.LICENCE_APPLICATION_DOCUMENT_COLLECTED,
        metadata: { documentId: document.id, label: document.label },
      },
    );
  }

  /**
   * Records a verified upload as the item's current scan (inside the
   * caller's transaction; StorageService.attach ran before it). The previous
   * scan stays in the history.
   */
  async attachWithinTransaction(
    actor: AuthenticatedTenantUser,
    application: LockedApplication,
    document: DocumentRow,
    verified: VerifiedUpload,
    meta: RequestMeta,
  ): Promise<void> {
    await this.storage.markAvailable(actor.tenantId, verified);
    await this.documents.setFile(actor.tenantId, application.id, document.id, {
      fileId: verified.fileId,
      at: this.clock.now(),
      byTenantUserId: actor.id,
    });
    await this.documents.addEvent({
      tenantId: actor.tenantId,
      applicationId: application.id,
      documentId: document.id,
      kind: ApplicationDocumentEventKind.FILE_ATTACHED,
      fileId: verified.fileId,
      actorTenantUserId: actor.id,
    });
    await this.access.record(
      actor,
      application.branchId,
      application.id,
      meta,
      {
        action: TenantAuditAction.LICENCE_APPLICATION_DOCUMENT_FILE_ATTACHED,
        metadata: {
          documentId: document.id,
          label: document.label,
          fileId: verified.fileId,
          previousFileId: document.fileId,
        },
      },
    );
  }

  // -- helpers --------------------------------------------------------------

  private async lockOpen(
    actor: AuthenticatedTenantUser,
    id: string,
  ): Promise<LockedApplication> {
    const application = await this.access.lockWritable(actor, id);
    assertStatus(application, OPEN_STATUSES);
    return application;
  }

  /** Locks the open application; the item must be on it and not removed. */
  private async lockItem(
    actor: AuthenticatedTenantUser,
    id: string,
    documentId: string,
  ): Promise<{ application: LockedApplication; document: DocumentRow }> {
    const application = await this.lockOpen(actor, id);
    const document = (await this.documents.list(actor.tenantId, id)).find(
      (d) => d.id === documentId,
    );
    if (!document) throw documentNotFound();
    if (document.removedAt) {
      throw new AppError(
        'CONFLICT',
        'DOCUMENT_REMOVED',
        'This document was removed from the checklist',
      );
    }
    return { application, document };
  }
}

function documentNotFound(): AppError {
  return new AppError(
    'NOT_FOUND',
    'APPLICATION_DOCUMENT_NOT_FOUND',
    'Document not found on this application',
  );
}

function noFile(kind: 'CONFLICT' | 'NOT_FOUND'): AppError {
  return new AppError(
    kind,
    'DOCUMENT_FILE_NOT_SET',
    'This document has no uploaded copy',
  );
}
