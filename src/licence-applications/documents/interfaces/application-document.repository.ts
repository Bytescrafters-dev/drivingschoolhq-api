import type { ApplicationDocumentEventKind } from '../../../generated/prisma/enums.js';
import type { PersonRef } from '../../applications/interfaces/licence-application.repository.js';

export const APPLICATION_DOCUMENT_REPOSITORY = Symbol(
  'APPLICATION_DOCUMENT_REPOSITORY',
);

export interface NewDocument {
  documentRequirementId: string | null;
  documentTypeId: string | null;
  label: string;
  instructions: string | null;
  isRequired: boolean;
  sortOrder: number;
  addedByTenantUserId: string | null;
}

/** Lean row (transaction-safe). */
export interface DocumentRow {
  id: string;
  documentRequirementId: string | null;
  label: string;
  isRequired: boolean;
  sortOrder: number;
  collectedAt: Date | null;
  collectionNotes: string | null;
  fileId: string | null;
  removedAt: Date | null;
}

export interface DocumentView {
  id: string;
  documentRequirementId: string | null;
  documentType: { id: string; code: string } | null;
  label: string;
  instructions: string | null;
  isRequired: boolean;
  sortOrder: number;
  collectedAt: Date | null;
  collectedBy: PersonRef | null;
  collectionNotes: string | null;
  file: {
    id: string;
    originalFileName: string;
    contentType: string;
    sizeBytes: number;
  } | null;
  fileAttachedAt: Date | null;
  fileAttachedBy: PersonRef | null;
  addedBy: PersonRef | null;
  removedAt: Date | null;
  removedBy: PersonRef | null;
  removalReason: string | null;
  events: {
    id: string;
    kind: ApplicationDocumentEventKind;
    fileId: string | null;
    notes: string | null;
    actor: PersonRef;
    createdAt: Date;
  }[];
}

export interface NewDocumentEvent {
  tenantId: string;
  applicationId: string;
  documentId: string;
  kind: ApplicationDocumentEventKind;
  fileId?: string | null;
  notes?: string | null;
  actorTenantUserId: string;
}

/**
 * An application's document checklist and its history (append-only).
 * Scoped by tenant and application; callers check access and hold the
 * application lock for writes.
 */
export interface ApplicationDocumentRepository {
  /** Inserts missing generated items (one per pinned requirement). */
  createMissing(
    tenantId: string,
    applicationId: string,
    documents: NewDocument[],
  ): Promise<void>;
  create(
    tenantId: string,
    applicationId: string,
    document: NewDocument,
  ): Promise<string>;
  list(tenantId: string, applicationId: string): Promise<DocumentRow[]>;
  setCollection(
    tenantId: string,
    applicationId: string,
    id: string,
    collection: {
      at: Date;
      byTenantUserId: string;
      notes: string | null;
    } | null,
  ): Promise<void>;
  setFile(
    tenantId: string,
    applicationId: string,
    id: string,
    file: { fileId: string; at: Date; byTenantUserId: string } | null,
  ): Promise<void>;
  markRemoved(
    tenantId: string,
    applicationId: string,
    id: string,
    removal: { at: Date; byTenantUserId: string; reason: string },
  ): Promise<void>;
  addEvent(event: NewDocumentEvent): Promise<void>;
  /** Several relations: call outside transactions. */
  listViews(tenantId: string, applicationId: string): Promise<DocumentView[]>;
}
