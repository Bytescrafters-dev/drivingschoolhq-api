-- Chunk 8c-2: vehicle maintenance history. Additive only.

-- CreateEnum
CREATE TYPE "MaintenanceType" AS ENUM ('ROUTINE_SERVICE', 'REPAIR', 'INSPECTION', 'OTHER');

-- CreateTable
CREATE TABLE "vehicle_maintenance_records" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "vehicleId" UUID NOT NULL,
    "maintenanceType" "MaintenanceType" NOT NULL,
    "performedAt" TIMESTAMP(3) NOT NULL,
    "odometerKm" INTEGER,
    "description" TEXT NOT NULL,
    "serviceProvider" TEXT,
    "cost" DECIMAL(12,2),
    "nextServiceDate" DATE,
    "nextServiceOdometerKm" INTEGER,
    "notes" TEXT,
    "recordedByTenantUserId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "vehicle_maintenance_records_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "vehicle_maintenance_records_tenantId_vehicleId_performedAt_idx" ON "vehicle_maintenance_records"("tenantId", "vehicleId", "performedAt");

-- CreateIndex
CREATE INDEX "vehicle_maintenance_records_tenantId_recordedByTenantUserId_idx" ON "vehicle_maintenance_records"("tenantId", "recordedByTenantUserId");

-- CreateIndex
CREATE UNIQUE INDEX "vehicle_maintenance_records_tenantId_id_key" ON "vehicle_maintenance_records"("tenantId", "id");

-- AddForeignKey
ALTER TABLE "vehicle_maintenance_records" ADD CONSTRAINT "vehicle_maintenance_records_tenantId_vehicleId_fkey" FOREIGN KEY ("tenantId", "vehicleId") REFERENCES "vehicles"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_maintenance_records" ADD CONSTRAINT "vehicle_maintenance_records_tenantId_recordedByTenantUserI_fkey" FOREIGN KEY ("tenantId", "recordedByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Hand-written invariants (not expressible in the Prisma schema).
ALTER TABLE "vehicle_maintenance_records" ADD CONSTRAINT "vehicle_maintenance_records_non_negative"
  CHECK (
    ("cost" IS NULL OR "cost" >= 0)
    AND ("odometerKm" IS NULL OR "odometerKm" >= 0)
    AND ("nextServiceOdometerKm" IS NULL OR "nextServiceOdometerKm" >= 0)
  );
