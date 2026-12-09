-- Application document checklist (Chunk 9E): checklist items, their history,
-- and the APPLICATION_DOCUMENT stored-file purpose (jpeg/png/pdf, 10 MB).

-- CreateEnum
CREATE TYPE "ApplicationDocumentEventKind" AS ENUM ('ADDED', 'COLLECTED', 'UNCOLLECTED', 'FILE_ATTACHED', 'FILE_REMOVED', 'REMOVED');

-- AlterEnum
ALTER TYPE "StoredFilePurpose" ADD VALUE 'APPLICATION_DOCUMENT';

-- CreateTable
CREATE TABLE "application_documents" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "applicationId" UUID NOT NULL,
    "documentRequirementId" UUID,
    "documentTypeId" UUID,
    "label" TEXT NOT NULL,
    "instructions" TEXT,
    "isRequired" BOOLEAN NOT NULL,
    "sortOrder" INTEGER NOT NULL,
    "collectedAt" TIMESTAMP(3),
    "collectedByTenantUserId" UUID,
    "collectionNotes" TEXT,
    "fileId" UUID,
    "fileAttachedAt" TIMESTAMP(3),
    "fileAttachedByTenantUserId" UUID,
    "addedByTenantUserId" UUID,
    "removedAt" TIMESTAMP(3),
    "removedByTenantUserId" UUID,
    "removalReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "application_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "application_document_events" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "applicationId" UUID NOT NULL,
    "documentId" UUID NOT NULL,
    "kind" "ApplicationDocumentEventKind" NOT NULL,
    "fileId" UUID,
    "notes" TEXT,
    "actorTenantUserId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "application_document_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "application_documents_tenantId_applicationId_idx" ON "application_documents"("tenantId", "applicationId");

-- CreateIndex
CREATE INDEX "application_documents_documentRequirementId_idx" ON "application_documents"("documentRequirementId");

-- CreateIndex
CREATE INDEX "application_documents_documentTypeId_idx" ON "application_documents"("documentTypeId");

-- CreateIndex
CREATE INDEX "application_documents_tenantId_fileId_idx" ON "application_documents"("tenantId", "fileId");

-- CreateIndex
CREATE INDEX "application_documents_tenantId_collectedByTenantUserId_idx" ON "application_documents"("tenantId", "collectedByTenantUserId");

-- CreateIndex
CREATE INDEX "application_documents_tenantId_fileAttachedByTenantUserId_idx" ON "application_documents"("tenantId", "fileAttachedByTenantUserId");

-- CreateIndex
CREATE INDEX "application_documents_tenantId_addedByTenantUserId_idx" ON "application_documents"("tenantId", "addedByTenantUserId");

-- CreateIndex
CREATE INDEX "application_documents_tenantId_removedByTenantUserId_idx" ON "application_documents"("tenantId", "removedByTenantUserId");

-- CreateIndex
CREATE UNIQUE INDEX "application_documents_tenantId_applicationId_id_key" ON "application_documents"("tenantId", "applicationId", "id");

-- CreateIndex
CREATE INDEX "application_document_events_document_idx" ON "application_document_events"("tenantId", "applicationId", "documentId", "createdAt");

-- CreateIndex
CREATE INDEX "application_document_events_tenantId_fileId_idx" ON "application_document_events"("tenantId", "fileId");

-- CreateIndex
CREATE INDEX "application_document_events_tenantId_actorTenantUserId_idx" ON "application_document_events"("tenantId", "actorTenantUserId");

-- AddForeignKey
ALTER TABLE "application_documents" ADD CONSTRAINT "application_documents_tenantId_applicationId_fkey" FOREIGN KEY ("tenantId", "applicationId") REFERENCES "licence_applications"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_documents" ADD CONSTRAINT "application_documents_documentRequirementId_fkey" FOREIGN KEY ("documentRequirementId") REFERENCES "application_type_document_requirements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_documents" ADD CONSTRAINT "application_documents_documentTypeId_fkey" FOREIGN KEY ("documentTypeId") REFERENCES "document_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_documents" ADD CONSTRAINT "application_documents_tenantId_collectedByTenantUserId_fkey" FOREIGN KEY ("tenantId", "collectedByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_documents" ADD CONSTRAINT "application_documents_tenantId_fileId_fkey" FOREIGN KEY ("tenantId", "fileId") REFERENCES "stored_files"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_documents" ADD CONSTRAINT "application_documents_tenantId_fileAttachedByTenantUserId_fkey" FOREIGN KEY ("tenantId", "fileAttachedByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_documents" ADD CONSTRAINT "application_documents_tenantId_addedByTenantUserId_fkey" FOREIGN KEY ("tenantId", "addedByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_documents" ADD CONSTRAINT "application_documents_tenantId_removedByTenantUserId_fkey" FOREIGN KEY ("tenantId", "removedByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_document_events" ADD CONSTRAINT "application_document_events_tenantId_applicationId_fkey" FOREIGN KEY ("tenantId", "applicationId") REFERENCES "licence_applications"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_document_events" ADD CONSTRAINT "application_document_events_document_fkey" FOREIGN KEY ("tenantId", "applicationId", "documentId") REFERENCES "application_documents"("tenantId", "applicationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_document_events" ADD CONSTRAINT "application_document_events_file_fkey" FOREIGN KEY ("tenantId", "fileId") REFERENCES "stored_files"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_document_events" ADD CONSTRAINT "application_document_events_tenantId_actorTenantUserId_fkey" FOREIGN KEY ("tenantId", "actorTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- =============================================================================
-- Hand-written constraints
-- =============================================================================

-- Types and sizes per purpose mirror src/storage/file-policy.ts.
ALTER TABLE "stored_files" DROP CONSTRAINT "stored_files_values";
ALTER TABLE "stored_files" ADD CONSTRAINT "stored_files_values"
  CHECK (
    char_length("originalFileName") BETWEEN 1 AND 200
    AND "sizeBytes" > 0
    AND (
      "purpose"::text <> 'CUSTOMER_PHOTO'
      OR ("contentType" IN ('image/jpeg', 'image/png') AND "sizeBytes" <= 5242880)
    )
    AND (
      -- Compared as text: a new enum value can't be used in the transaction
      -- that adds it.
      "purpose"::text <> 'APPLICATION_DOCUMENT'
      OR ("contentType" IN ('image/jpeg', 'image/png', 'application/pdf') AND "sizeBytes" <= 10485760)
    )
    AND (("status" = 'AVAILABLE') = ("availableAt" IS NOT NULL))
    AND (("status" = 'AVAILABLE') = ("storageKey" IS NOT NULL))
    AND (
      "storageKey" IS NULL
      OR "storageKey" LIKE 'tenants/' || "tenantId"::text || '/files/' || "id"::text || '/%'
    )
  );

-- One item per pinned requirement (extra items have none).
CREATE UNIQUE INDEX "application_documents_requirement_key"
  ON "application_documents"("applicationId", "documentRequirementId")
  WHERE "documentRequirementId" IS NOT NULL;

ALTER TABLE "application_documents" ADD CONSTRAINT "application_documents_values_chk" CHECK (
  char_length("label") BETWEEN 1 AND 200
  AND ("instructions" IS NULL OR char_length("instructions") BETWEEN 1 AND 2000)
  AND ("collectedAt" IS NULL) = ("collectedByTenantUserId" IS NULL)
  AND ("collectedAt" IS NOT NULL OR "collectionNotes" IS NULL)
  AND ("collectionNotes" IS NULL OR char_length("collectionNotes") BETWEEN 1 AND 500)
  AND ("fileId" IS NULL) = ("fileAttachedAt" IS NULL)
  AND ("fileAttachedAt" IS NULL) = ("fileAttachedByTenantUserId" IS NULL)
  -- Extra items: added by staff, never required; only they can be removed.
  AND ("documentRequirementId" IS NULL) = ("addedByTenantUserId" IS NOT NULL)
  AND ("documentRequirementId" IS NOT NULL OR NOT "isRequired")
  AND ("documentRequirementId" IS NULL OR "documentTypeId" IS NOT NULL)
  AND ("removedAt" IS NULL OR "documentRequirementId" IS NULL)
  AND ("removedAt" IS NULL) = ("removedByTenantUserId" IS NULL)
  AND ("removedAt" IS NULL) = ("removalReason" IS NULL)
  AND ("removalReason" IS NULL OR char_length("removalReason") BETWEEN 1 AND 500)
);

ALTER TABLE "application_document_events" ADD CONSTRAINT "application_document_events_values_chk" CHECK (
  ("kind" IN ('FILE_ATTACHED', 'FILE_REMOVED')) = ("fileId" IS NOT NULL)
  AND ("notes" IS NULL OR char_length("notes") BETWEEN 1 AND 500)
  AND ("kind" NOT IN ('UNCOLLECTED', 'REMOVED') OR "notes" IS NOT NULL)
);

CREATE TRIGGER "application_document_events_append_only"
  BEFORE UPDATE OR DELETE ON "application_document_events"
  FOR EACH ROW EXECUTE FUNCTION application_finance_prevent_modification();

-- Checklists for applications created before this migration (development data).
INSERT INTO "application_documents" (
  "id", "tenantId", "applicationId", "documentRequirementId", "documentTypeId",
  "label", "instructions", "isRequired", "sortOrder", "createdAt", "updatedAt"
)
SELECT gen_random_uuid(), a."tenantId", a."id", r."id", r."documentTypeId",
  r."label", r."instructions", r."isRequired", r."sortOrder",
  CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "licence_applications" a
JOIN "application_type_document_requirements" r ON r."versionId" = a."applicationTypeVersionId";
