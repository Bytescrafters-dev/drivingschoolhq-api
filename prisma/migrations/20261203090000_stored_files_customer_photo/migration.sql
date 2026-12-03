-- Chunk 9B: file storage foundation (private S3 objects, immutable file
-- records) and the customer's current profile photo.

-- CreateEnum
CREATE TYPE "StoredFilePurpose" AS ENUM ('CUSTOMER_PHOTO');

-- CreateEnum
CREATE TYPE "StoredFileStatus" AS ENUM ('PENDING', 'AVAILABLE');

-- AlterTable
ALTER TABLE "customers" ADD COLUMN     "profilePhotoFileId" UUID;

-- CreateTable
CREATE TABLE "stored_files" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "purpose" "StoredFilePurpose" NOT NULL,
    "storageKey" TEXT,
    "contentType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "originalFileName" TEXT NOT NULL,
    "status" "StoredFileStatus" NOT NULL DEFAULT 'PENDING',
    "uploadedByTenantUserId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "availableAt" TIMESTAMP(3),

    CONSTRAINT "stored_files_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "stored_files_storageKey_key" ON "stored_files"("storageKey");

-- CreateIndex
CREATE INDEX "stored_files_status_createdAt_idx" ON "stored_files"("status", "createdAt");

-- CreateIndex
CREATE INDEX "stored_files_tenantId_uploadedByTenantUserId_idx" ON "stored_files"("tenantId", "uploadedByTenantUserId");

-- CreateIndex
CREATE UNIQUE INDEX "stored_files_tenantId_id_key" ON "stored_files"("tenantId", "id");

-- CreateIndex
CREATE INDEX "customers_tenantId_profilePhotoFileId_idx" ON "customers"("tenantId", "profilePhotoFileId");

-- AddForeignKey
ALTER TABLE "customers" ADD CONSTRAINT "customers_tenantId_profilePhotoFileId_fkey" FOREIGN KEY ("tenantId", "profilePhotoFileId") REFERENCES "stored_files"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stored_files" ADD CONSTRAINT "stored_files_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stored_files" ADD CONSTRAINT "stored_files_tenantId_uploadedByTenantUserId_fkey" FOREIGN KEY ("tenantId", "uploadedByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------
-- Hand-written invariants
-- ---------------------------------------------------------------------------

-- PENDING files have no permanent object yet; AVAILABLE files have exactly
-- one, under the tenant's prefix and the file id (written once by the API).
-- Types and sizes per purpose mirror src/storage/file-policy.ts.
ALTER TABLE "stored_files" ADD CONSTRAINT "stored_files_values"
  CHECK (
    char_length("originalFileName") BETWEEN 1 AND 200
    AND "sizeBytes" > 0
    AND (
      "purpose" <> 'CUSTOMER_PHOTO'
      OR ("contentType" IN ('image/jpeg', 'image/png') AND "sizeBytes" <= 5242880)
    )
    AND (("status" = 'AVAILABLE') = ("availableAt" IS NOT NULL))
    AND (("status" = 'AVAILABLE') = ("storageKey" IS NOT NULL))
    AND (
      "storageKey" IS NULL
      OR "storageKey" LIKE 'tenants/' || "tenantId"::text || '/files/' || "id"::text || '/%'
    )
  );
