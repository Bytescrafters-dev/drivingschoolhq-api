import type { DocumentView } from './interfaces/application-document.repository.js';

/**
 * The checklist with progress counted from collection only (never from
 * uploaded files). Removed extra items are listed separately.
 */
export function toDocumentsResponse(
  documents: DocumentView[],
  withFileDetails: boolean,
) {
  const current = documents.filter((d) => !d.removedAt);
  const count = (items: DocumentView[]) => ({
    total: items.length,
    collected: items.filter((d) => d.collectedAt).length,
  });
  const required = count(current.filter((d) => d.isRequired));
  const optional = count(current.filter((d) => !d.isRequired));
  return {
    progress: {
      required: required.total,
      requiredCollected: required.collected,
      optional: optional.total,
      optionalCollected: optional.collected,
      withFile: current.filter((d) => d.file).length,
    },
    items: current.map((d) => toDocumentResponse(d, withFileDetails)),
    removed: documents
      .filter((d) => d.removedAt)
      .map((d) => toDocumentResponse(d, withFileDetails)),
  };
}

function toDocumentResponse(d: DocumentView, withFileDetails: boolean) {
  return {
    id: d.id,
    source: d.documentRequirementId
      ? ('CONFIGURED' as const)
      : ('EXTRA' as const),
    documentType: d.documentType,
    label: d.label,
    instructions: d.instructions,
    isRequired: d.isRequired,
    collected: d.collectedAt
      ? { at: d.collectedAt, by: d.collectedBy, notes: d.collectionNotes }
      : null,
    // Without scan access: only that a scan exists (file names can carry
    // identity numbers).
    file: d.file
      ? !withFileDetails
        ? { attachedAt: d.fileAttachedAt }
        : {
            fileId: d.file.id,
            fileName: d.file.originalFileName,
            contentType: d.file.contentType,
            sizeBytes: d.file.sizeBytes,
            attachedAt: d.fileAttachedAt,
            attachedBy: d.fileAttachedBy,
          }
      : null,
    addedBy: d.addedBy,
    removed: d.removedAt
      ? { at: d.removedAt, by: d.removedBy, reason: d.removalReason }
      : null,
    history: withFileDetails
      ? d.events
      : d.events.map(({ fileId: _fileId, ...event }) => event),
  };
}
