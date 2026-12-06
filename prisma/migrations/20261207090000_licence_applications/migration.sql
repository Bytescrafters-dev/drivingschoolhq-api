-- Licence application core (Chunk 9B): applications, applicant and
-- existing-licence snapshots, requested vehicle classes.

-- CreateEnum
CREATE TYPE "LicenceApplicationStatus" AS ENUM ('DRAFT', 'ACTIVE', 'ON_HOLD', 'COMPLETED', 'REJECTED', 'CANCELLED', 'ABANDONED');

-- CreateEnum
CREATE TYPE "ApplicationVehicleClassStatus" AS ENUM ('ACTIVE', 'CANCELLED', 'COMPLETED');

-- CreateTable
CREATE TABLE "licence_applications" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "branchId" UUID NOT NULL,
    "customerId" UUID NOT NULL,
    "applicationTypeVersionId" UUID NOT NULL,
    "applicationNumber" TEXT NOT NULL,
    "scanIdentifier" UUID NOT NULL,
    "status" "LicenceApplicationStatus" NOT NULL DEFAULT 'DRAFT',
    "revision" INTEGER NOT NULL DEFAULT 1,
    "dmtApplicationDate" DATE,
    "activatedAt" TIMESTAMP(3),
    "finalizedAt" TIMESTAMP(3),
    "finalizedByTenantUserId" UUID,
    "finalizationReason" TEXT,
    "createdByTenantUserId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "licence_applications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "applicant_snapshots" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "applicationId" UUID NOT NULL,
    "lastName" TEXT NOT NULL,
    "otherNames" TEXT NOT NULL,
    "nameWithInitials" TEXT NOT NULL,
    "dateOfBirth" DATE NOT NULL,
    "gender" "Gender" NOT NULL,
    "nicNumber" TEXT,
    "nicKey" TEXT,
    "passportNumber" TEXT,
    "passportCountry" CHAR(2),
    "nationality" CHAR(2) NOT NULL,
    "phone" TEXT NOT NULL,
    "email" TEXT,
    "addressLine1" TEXT NOT NULL,
    "addressLine2" TEXT,
    "city" TEXT NOT NULL,
    "district" "District" NOT NULL,
    "postalCode" TEXT,
    "heightCm" INTEGER,
    "photoFileId" UUID,
    "drivingConditionTypes" "DrivingConditionType"[],
    "requiresSpecialAssessment" BOOLEAN NOT NULL,
    "capturedAt" TIMESTAMP(3) NOT NULL,
    "lockedAt" TIMESTAMP(3),

    CONSTRAINT "applicant_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "existing_licence_snapshots" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "applicationId" UUID NOT NULL,
    "licenceNumber" TEXT,
    "currentCardIssuedAt" DATE,
    "expiresAt" DATE,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "existing_licence_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "existing_licence_classes" (
    "snapshotId" UUID NOT NULL,
    "vehicleClassId" UUID NOT NULL,
    "firstObtainedAt" DATE,

    CONSTRAINT "existing_licence_classes_pkey" PRIMARY KEY ("snapshotId","vehicleClassId")
);

-- CreateTable
CREATE TABLE "application_vehicle_classes" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "applicationId" UUID NOT NULL,
    "vehicleClassId" UUID NOT NULL,
    "status" "ApplicationVehicleClassStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "application_vehicle_classes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "licence_applications_scanIdentifier_key" ON "licence_applications"("scanIdentifier");

-- CreateIndex
CREATE INDEX "licence_applications_tenantId_branchId_status_createdAt_idx" ON "licence_applications"("tenantId", "branchId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "licence_applications_tenantId_customerId_createdAt_idx" ON "licence_applications"("tenantId", "customerId", "createdAt");

-- CreateIndex
CREATE INDEX "licence_applications_tenantId_applicationTypeVersionId_idx" ON "licence_applications"("tenantId", "applicationTypeVersionId");

-- CreateIndex
CREATE INDEX "licence_applications_applicationTypeVersionId_idx" ON "licence_applications"("applicationTypeVersionId");

-- CreateIndex
CREATE INDEX "licence_applications_tenantId_createdByTenantUserId_idx" ON "licence_applications"("tenantId", "createdByTenantUserId");

-- CreateIndex
CREATE INDEX "licence_applications_tenantId_finalizedByTenantUserId_idx" ON "licence_applications"("tenantId", "finalizedByTenantUserId");

-- CreateIndex
CREATE UNIQUE INDEX "licence_applications_tenantId_id_key" ON "licence_applications"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "licence_applications_tenantId_applicationNumber_key" ON "licence_applications"("tenantId", "applicationNumber");

-- CreateIndex
CREATE INDEX "applicant_snapshots_tenantId_photoFileId_idx" ON "applicant_snapshots"("tenantId", "photoFileId");

-- CreateIndex
CREATE UNIQUE INDEX "applicant_snapshots_tenantId_applicationId_key" ON "applicant_snapshots"("tenantId", "applicationId");

-- CreateIndex
CREATE UNIQUE INDEX "existing_licence_snapshots_tenantId_applicationId_key" ON "existing_licence_snapshots"("tenantId", "applicationId");

-- CreateIndex
CREATE INDEX "existing_licence_classes_vehicleClassId_idx" ON "existing_licence_classes"("vehicleClassId");

-- CreateIndex
CREATE INDEX "application_vehicle_classes_vehicleClassId_idx" ON "application_vehicle_classes"("vehicleClassId");

-- CreateIndex
CREATE UNIQUE INDEX "application_vehicle_classes_applicationId_vehicleClassId_key" ON "application_vehicle_classes"("applicationId", "vehicleClassId");

-- CreateIndex
CREATE UNIQUE INDEX "application_vehicle_classes_tenantId_applicationId_id_key" ON "application_vehicle_classes"("tenantId", "applicationId", "id");

-- AddForeignKey
ALTER TABLE "licence_applications" ADD CONSTRAINT "licence_applications_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "licence_applications" ADD CONSTRAINT "licence_applications_tenantId_branchId_fkey" FOREIGN KEY ("tenantId", "branchId") REFERENCES "branches"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "licence_applications" ADD CONSTRAINT "licence_applications_tenantId_customerId_fkey" FOREIGN KEY ("tenantId", "customerId") REFERENCES "customers"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "licence_applications" ADD CONSTRAINT "licence_applications_applicationTypeVersionId_fkey" FOREIGN KEY ("applicationTypeVersionId") REFERENCES "licence_application_type_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "licence_applications" ADD CONSTRAINT "licence_applications_tenantId_finalizedByTenantUserId_fkey" FOREIGN KEY ("tenantId", "finalizedByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "licence_applications" ADD CONSTRAINT "licence_applications_tenantId_createdByTenantUserId_fkey" FOREIGN KEY ("tenantId", "createdByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "applicant_snapshots" ADD CONSTRAINT "applicant_snapshots_tenantId_applicationId_fkey" FOREIGN KEY ("tenantId", "applicationId") REFERENCES "licence_applications"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "applicant_snapshots" ADD CONSTRAINT "applicant_snapshots_tenantId_photoFileId_fkey" FOREIGN KEY ("tenantId", "photoFileId") REFERENCES "stored_files"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "existing_licence_snapshots" ADD CONSTRAINT "existing_licence_snapshots_tenantId_applicationId_fkey" FOREIGN KEY ("tenantId", "applicationId") REFERENCES "licence_applications"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "existing_licence_classes" ADD CONSTRAINT "existing_licence_classes_snapshotId_fkey" FOREIGN KEY ("snapshotId") REFERENCES "existing_licence_snapshots"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "existing_licence_classes" ADD CONSTRAINT "existing_licence_classes_vehicleClassId_fkey" FOREIGN KEY ("vehicleClassId") REFERENCES "vehicle_classes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_vehicle_classes" ADD CONSTRAINT "application_vehicle_classes_tenantId_applicationId_fkey" FOREIGN KEY ("tenantId", "applicationId") REFERENCES "licence_applications"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_vehicle_classes" ADD CONSTRAINT "application_vehicle_classes_vehicleClassId_fkey" FOREIGN KEY ("vehicleClassId") REFERENCES "vehicle_classes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- =============================================================================
-- Hand-written constraints
-- =============================================================================

-- One open application (draft, active or on hold) per customer per tenant,
-- across all branches and application types.
CREATE UNIQUE INDEX "licence_applications_one_open_per_customer_key"
  ON "licence_applications"("tenantId", "customerId")
  WHERE "status" IN ('DRAFT', 'ACTIVE', 'ON_HOLD');

ALTER TABLE "licence_applications" ADD CONSTRAINT "licence_applications_values_chk" CHECK (
  "applicationNumber" ~ '^LA-[0-9]{6,}$'
  AND "revision" >= 1
  AND ("finalizationReason" IS NULL OR char_length("finalizationReason") BETWEEN 1 AND 500)
);

-- Final statuses carry who closed the case and when; open ones don't.
ALTER TABLE "licence_applications" ADD CONSTRAINT "licence_applications_lifecycle_chk" CHECK (
  ("status" IN ('COMPLETED', 'REJECTED', 'CANCELLED', 'ABANDONED')) = ("finalizedAt" IS NOT NULL)
  AND ("finalizedAt" IS NULL) = ("finalizedByTenantUserId" IS NULL)
  AND ("status" <> 'DRAFT' OR "activatedAt" IS NULL)
  AND ("status" NOT IN ('ACTIVE', 'ON_HOLD', 'COMPLETED') OR "activatedAt" IS NOT NULL)
);

ALTER TABLE "applicant_snapshots" ADD CONSTRAINT "applicant_snapshots_values_chk" CHECK (
  "drivingConditionTypes" IS NOT NULL
  AND ("nicKey" IS NOT NULL OR "passportNumber" IS NOT NULL)
  AND ("passportNumber" IS NULL) = ("passportCountry" IS NULL)
  AND ("heightCm" IS NULL OR "heightCm" BETWEEN 50 AND 250)
  AND "requiresSpecialAssessment" = (cardinality("drivingConditionTypes") > 0)
);

ALTER TABLE "existing_licence_snapshots" ADD CONSTRAINT "existing_licence_snapshots_values_chk" CHECK (
  ("licenceNumber" IS NULL OR char_length("licenceNumber") BETWEEN 1 AND 50)
  AND ("expiresAt" IS NULL OR "currentCardIssuedAt" IS NULL OR "expiresAt" >= "currentCardIssuedAt")
);
