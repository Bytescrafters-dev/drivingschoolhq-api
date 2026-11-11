-- Chunk 8c-1: vehicles (fleet foundation) and odometer history. Additive only.

-- CreateEnum
CREATE TYPE "VehicleOwnershipType" AS ENUM ('TENANT_OWNED', 'EXTERNAL');

-- CreateEnum
CREATE TYPE "VehicleStatus" AS ENUM ('ACTIVE', 'MAINTENANCE', 'UNAVAILABLE', 'RETIRED');

-- CreateEnum
CREATE TYPE "TransmissionType" AS ENUM ('MANUAL', 'AUTOMATIC');

-- CreateEnum
CREATE TYPE "OdometerSource" AS ENUM ('INITIAL', 'MANUAL', 'CORRECTION', 'MAINTENANCE', 'TRAINING_SESSION_START', 'TRAINING_SESSION_END', 'INTERNAL_LOAN_HANDOVER', 'INTERNAL_LOAN_RETURN', 'RENTAL_IN_HANDOVER', 'RENTAL_IN_RETURN', 'RENTAL_OUT_HANDOVER', 'RENTAL_OUT_RETURN');

-- CreateTable
CREATE TABLE "vehicles" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "ownershipType" "VehicleOwnershipType" NOT NULL,
    "homeBranchId" UUID,
    "vehicleClassId" UUID NOT NULL,
    "registrationNumber" TEXT NOT NULL,
    "make" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "year" INTEGER,
    "transmission" "TransmissionType",
    "hasDualControls" BOOLEAN NOT NULL DEFAULT false,
    "status" "VehicleStatus" NOT NULL DEFAULT 'ACTIVE',
    "retiredAt" TIMESTAMP(3),
    "currentOdometerKm" INTEGER,
    "revenueLicenceNumber" TEXT,
    "revenueLicenceExpiresOn" DATE,
    "insuranceProvider" TEXT,
    "insurancePolicyNumber" TEXT,
    "insuranceExpiresOn" DATE,
    "createdByTenantUserId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "vehicles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vehicle_odometer_readings" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "vehicleId" UUID NOT NULL,
    "readingKm" INTEGER NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL,
    "sourceType" "OdometerSource" NOT NULL,
    "sourceId" UUID,
    "recordedByTenantUserId" UUID,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "vehicle_odometer_readings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "vehicles_tenantId_homeBranchId_status_idx" ON "vehicles"("tenantId", "homeBranchId", "status");

-- CreateIndex
CREATE INDEX "vehicles_tenantId_ownershipType_status_idx" ON "vehicles"("tenantId", "ownershipType", "status");

-- CreateIndex
CREATE INDEX "vehicles_tenantId_createdByTenantUserId_idx" ON "vehicles"("tenantId", "createdByTenantUserId");

-- CreateIndex
CREATE INDEX "vehicles_vehicleClassId_idx" ON "vehicles"("vehicleClassId");

-- CreateIndex
CREATE UNIQUE INDEX "vehicles_tenantId_id_key" ON "vehicles"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "vehicles_tenantId_registrationNumber_key" ON "vehicles"("tenantId", "registrationNumber");

-- CreateIndex
CREATE INDEX "vehicle_odometer_readings_tenantId_vehicleId_recordedAt_idx" ON "vehicle_odometer_readings"("tenantId", "vehicleId", "recordedAt");

-- CreateIndex
CREATE INDEX "vehicle_odometer_readings_tenantId_recordedByTenantUserId_idx" ON "vehicle_odometer_readings"("tenantId", "recordedByTenantUserId");

-- AddForeignKey
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_tenantId_homeBranchId_fkey" FOREIGN KEY ("tenantId", "homeBranchId") REFERENCES "branches"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_vehicleClassId_fkey" FOREIGN KEY ("vehicleClassId") REFERENCES "vehicle_classes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_tenantId_createdByTenantUserId_fkey" FOREIGN KEY ("tenantId", "createdByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_odometer_readings" ADD CONSTRAINT "vehicle_odometer_readings_tenantId_vehicleId_fkey" FOREIGN KEY ("tenantId", "vehicleId") REFERENCES "vehicles"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_odometer_readings" ADD CONSTRAINT "vehicle_odometer_readings_tenantId_recordedByTenantUserId_fkey" FOREIGN KEY ("tenantId", "recordedByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Hand-written invariants (not expressible in the Prisma schema).
-- Tenant-owned vehicles have a home branch; external vehicles never do.
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_home_branch_matches_ownership"
  CHECK (("ownershipType" = 'TENANT_OWNED') = ("homeBranchId" IS NOT NULL));
-- retiredAt is set exactly when the vehicle is RETIRED.
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_retired_at_matches_status"
  CHECK (("status" = 'RETIRED') = ("retiredAt" IS NOT NULL));
ALTER TABLE "vehicles" ADD CONSTRAINT "vehicles_current_odometer_non_negative"
  CHECK ("currentOdometerKm" IS NULL OR "currentOdometerKm" >= 0);
ALTER TABLE "vehicle_odometer_readings" ADD CONSTRAINT "vehicle_odometer_readings_non_negative"
  CHECK ("readingKm" >= 0);
