-- Chunk 8c-3a: vehicle bookings (internal loans, rental-in columns, rental-out). Additive only.

-- CreateEnum
CREATE TYPE "VehicleAccessType" AS ENUM ('INTERNAL_LOAN', 'RENTAL_IN');

-- CreateEnum
CREATE TYPE "VehicleBookingStatus" AS ENUM ('SCHEDULED', 'ACTIVE', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "RentalRateType" AS ENUM ('FREE', 'FLAT', 'PER_HOUR', 'PER_DAY', 'PER_KM');

-- CreateTable
CREATE TABLE "branch_vehicle_accesses" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "vehicleId" UUID NOT NULL,
    "branchId" UUID NOT NULL,
    "accessType" "VehicleAccessType" NOT NULL,
    "lenderBranchId" UUID,
    "status" "VehicleBookingStatus" NOT NULL DEFAULT 'SCHEDULED',
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "handedOverAt" TIMESTAMP(3),
    "handoverOdometerKm" INTEGER,
    "returnedAt" TIMESTAMP(3),
    "returnOdometerKm" INTEGER,
    "cancelledAt" TIMESTAMP(3),
    "cancelReason" TEXT,
    "provider" TEXT,
    "providerContact" TEXT,
    "rateType" "RentalRateType",
    "rateAmount" DECIMAL(12,2),
    "estimatedAmount" DECIMAL(12,2),
    "finalAmount" DECIMAL(12,2),
    "notes" TEXT,
    "createdByTenantUserId" UUID NOT NULL,
    "handedOverByTenantUserId" UUID,
    "returnedByTenantUserId" UUID,
    "cancelledByTenantUserId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "branch_vehicle_accesses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "vehicle_rental_outs" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "vehicleId" UUID NOT NULL,
    "homeBranchId" UUID NOT NULL,
    "status" "VehicleBookingStatus" NOT NULL DEFAULT 'SCHEDULED',
    "renterName" TEXT NOT NULL,
    "renterPhone" TEXT,
    "renterReference" TEXT,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "handedOverAt" TIMESTAMP(3),
    "handoverOdometerKm" INTEGER,
    "returnedAt" TIMESTAMP(3),
    "returnOdometerKm" INTEGER,
    "cancelledAt" TIMESTAMP(3),
    "cancelReason" TEXT,
    "rateType" "RentalRateType" NOT NULL,
    "rateAmount" DECIMAL(12,2) NOT NULL,
    "estimatedAmount" DECIMAL(12,2),
    "finalAmount" DECIMAL(12,2),
    "notes" TEXT,
    "createdByTenantUserId" UUID NOT NULL,
    "handedOverByTenantUserId" UUID,
    "returnedByTenantUserId" UUID,
    "cancelledByTenantUserId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "vehicle_rental_outs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "branch_vehicle_accesses_tenantId_vehicleId_status_startsAt_idx" ON "branch_vehicle_accesses"("tenantId", "vehicleId", "status", "startsAt");

-- CreateIndex
CREATE INDEX "branch_vehicle_accesses_tenantId_branchId_status_startsAt_idx" ON "branch_vehicle_accesses"("tenantId", "branchId", "status", "startsAt");

-- CreateIndex
CREATE INDEX "branch_vehicle_accesses_tenantId_lenderBranchId_status_star_idx" ON "branch_vehicle_accesses"("tenantId", "lenderBranchId", "status", "startsAt");

-- CreateIndex
CREATE INDEX "branch_vehicle_accesses_tenantId_createdByTenantUserId_idx" ON "branch_vehicle_accesses"("tenantId", "createdByTenantUserId");

-- CreateIndex
CREATE UNIQUE INDEX "branch_vehicle_accesses_tenantId_id_key" ON "branch_vehicle_accesses"("tenantId", "id");

-- CreateIndex
CREATE INDEX "vehicle_rental_outs_tenantId_vehicleId_status_startsAt_idx" ON "vehicle_rental_outs"("tenantId", "vehicleId", "status", "startsAt");

-- CreateIndex
CREATE INDEX "vehicle_rental_outs_tenantId_homeBranchId_status_startsAt_idx" ON "vehicle_rental_outs"("tenantId", "homeBranchId", "status", "startsAt");

-- CreateIndex
CREATE INDEX "vehicle_rental_outs_tenantId_createdByTenantUserId_idx" ON "vehicle_rental_outs"("tenantId", "createdByTenantUserId");

-- CreateIndex
CREATE UNIQUE INDEX "vehicle_rental_outs_tenantId_id_key" ON "vehicle_rental_outs"("tenantId", "id");

-- AddForeignKey
ALTER TABLE "branch_vehicle_accesses" ADD CONSTRAINT "branch_vehicle_accesses_tenantId_vehicleId_fkey" FOREIGN KEY ("tenantId", "vehicleId") REFERENCES "vehicles"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "branch_vehicle_accesses" ADD CONSTRAINT "branch_vehicle_accesses_tenantId_branchId_fkey" FOREIGN KEY ("tenantId", "branchId") REFERENCES "branches"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "branch_vehicle_accesses" ADD CONSTRAINT "branch_vehicle_accesses_tenantId_lenderBranchId_fkey" FOREIGN KEY ("tenantId", "lenderBranchId") REFERENCES "branches"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "branch_vehicle_accesses" ADD CONSTRAINT "branch_vehicle_accesses_tenantId_createdByTenantUserId_fkey" FOREIGN KEY ("tenantId", "createdByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "branch_vehicle_accesses" ADD CONSTRAINT "branch_vehicle_accesses_tenantId_handedOverByTenantUserId_fkey" FOREIGN KEY ("tenantId", "handedOverByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "branch_vehicle_accesses" ADD CONSTRAINT "branch_vehicle_accesses_tenantId_returnedByTenantUserId_fkey" FOREIGN KEY ("tenantId", "returnedByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "branch_vehicle_accesses" ADD CONSTRAINT "branch_vehicle_accesses_tenantId_cancelledByTenantUserId_fkey" FOREIGN KEY ("tenantId", "cancelledByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_rental_outs" ADD CONSTRAINT "vehicle_rental_outs_tenantId_vehicleId_fkey" FOREIGN KEY ("tenantId", "vehicleId") REFERENCES "vehicles"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_rental_outs" ADD CONSTRAINT "vehicle_rental_outs_tenantId_homeBranchId_fkey" FOREIGN KEY ("tenantId", "homeBranchId") REFERENCES "branches"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_rental_outs" ADD CONSTRAINT "vehicle_rental_outs_tenantId_createdByTenantUserId_fkey" FOREIGN KEY ("tenantId", "createdByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_rental_outs" ADD CONSTRAINT "vehicle_rental_outs_tenantId_handedOverByTenantUserId_fkey" FOREIGN KEY ("tenantId", "handedOverByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_rental_outs" ADD CONSTRAINT "vehicle_rental_outs_tenantId_returnedByTenantUserId_fkey" FOREIGN KEY ("tenantId", "returnedByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_rental_outs" ADD CONSTRAINT "vehicle_rental_outs_tenantId_cancelledByTenantUserId_fkey" FOREIGN KEY ("tenantId", "cancelledByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Hand-written invariants (not expressible in the Prisma schema).

-- Lifecycle: each status has exactly its timestamps.
ALTER TABLE "branch_vehicle_accesses" ADD CONSTRAINT "branch_vehicle_accesses_lifecycle"
  CHECK (
    "endsAt" > "startsAt"
    AND (
      ("status" = 'SCHEDULED' AND "handedOverAt" IS NULL AND "returnedAt" IS NULL AND "cancelledAt" IS NULL)
      OR ("status" = 'ACTIVE' AND "handedOverAt" IS NOT NULL AND "returnedAt" IS NULL AND "cancelledAt" IS NULL)
      OR ("status" = 'COMPLETED' AND "handedOverAt" IS NOT NULL AND "returnedAt" IS NOT NULL
          AND "returnedAt" >= "handedOverAt" AND "cancelledAt" IS NULL)
      OR ("status" = 'CANCELLED' AND "handedOverAt" IS NULL AND "returnedAt" IS NULL AND "cancelledAt" IS NOT NULL)
    )
  );

ALTER TABLE "branch_vehicle_accesses" ADD CONSTRAINT "branch_vehicle_accesses_odometer"
  CHECK (
    ("handoverOdometerKm" IS NULL OR "handoverOdometerKm" >= 0)
    AND ("returnOdometerKm" IS NULL OR "returnOdometerKm" >= 0)
    AND ("handoverOdometerKm" IS NULL OR "returnOdometerKm" IS NULL OR "returnOdometerKm" >= "handoverOdometerKm")
  );

-- INTERNAL_LOAN: lender branch, other than the borrower; odometer at handover/return; no
-- provider or pricing. RENTAL_IN: provider and rate; no lender branch.
ALTER TABLE "branch_vehicle_accesses" ADD CONSTRAINT "branch_vehicle_accesses_type_columns"
  CHECK (
    (
      "accessType" = 'INTERNAL_LOAN'
      AND "lenderBranchId" IS NOT NULL AND "lenderBranchId" <> "branchId"
      AND "provider" IS NULL AND "providerContact" IS NULL AND "rateType" IS NULL
      AND "rateAmount" IS NULL AND "estimatedAmount" IS NULL AND "finalAmount" IS NULL
      AND ("handedOverAt" IS NULL OR "handoverOdometerKm" IS NOT NULL)
      AND ("returnedAt" IS NULL OR "returnOdometerKm" IS NOT NULL)
    )
    OR (
      "accessType" = 'RENTAL_IN'
      AND "lenderBranchId" IS NULL
      AND "provider" IS NOT NULL AND "rateType" IS NOT NULL AND "rateAmount" IS NOT NULL
    )
  );

ALTER TABLE "branch_vehicle_accesses" ADD CONSTRAINT "branch_vehicle_accesses_non_negative_amounts"
  CHECK (
    ("rateAmount" IS NULL OR "rateAmount" >= 0)
    AND ("estimatedAmount" IS NULL OR "estimatedAmount" >= 0)
    AND ("finalAmount" IS NULL OR "finalAmount" >= 0)
  );

ALTER TABLE "vehicle_rental_outs" ADD CONSTRAINT "vehicle_rental_outs_lifecycle"
  CHECK (
    "endsAt" > "startsAt"
    AND (
      ("status" = 'SCHEDULED' AND "handedOverAt" IS NULL AND "returnedAt" IS NULL AND "cancelledAt" IS NULL
          AND "finalAmount" IS NULL)
      OR ("status" = 'ACTIVE' AND "handedOverAt" IS NOT NULL AND "handoverOdometerKm" IS NOT NULL
          AND "returnedAt" IS NULL AND "cancelledAt" IS NULL AND "finalAmount" IS NULL)
      OR ("status" = 'COMPLETED' AND "handedOverAt" IS NOT NULL AND "handoverOdometerKm" IS NOT NULL
          AND "returnedAt" IS NOT NULL AND "returnOdometerKm" IS NOT NULL
          AND "returnedAt" >= "handedOverAt" AND "cancelledAt" IS NULL AND "finalAmount" IS NOT NULL)
      OR ("status" = 'CANCELLED' AND "handedOverAt" IS NULL AND "returnedAt" IS NULL AND "cancelledAt" IS NOT NULL
          AND "finalAmount" IS NULL)
    )
  );

ALTER TABLE "vehicle_rental_outs" ADD CONSTRAINT "vehicle_rental_outs_odometer"
  CHECK (
    ("handoverOdometerKm" IS NULL OR "handoverOdometerKm" >= 0)
    AND ("returnOdometerKm" IS NULL OR "returnOdometerKm" >= 0)
    AND ("handoverOdometerKm" IS NULL OR "returnOdometerKm" IS NULL OR "returnOdometerKm" >= "handoverOdometerKm")
  );

-- FREE rentals cost nothing.
ALTER TABLE "vehicle_rental_outs" ADD CONSTRAINT "vehicle_rental_outs_amounts"
  CHECK (
    "rateAmount" >= 0
    AND ("estimatedAmount" IS NULL OR "estimatedAmount" >= 0)
    AND ("finalAmount" IS NULL OR "finalAmount" >= 0)
    AND ("rateType" <> 'FREE' OR "rateAmount" = 0)
  );
