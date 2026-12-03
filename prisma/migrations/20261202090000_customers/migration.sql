-- Chunk 9A: customer core (school-wide customers, driving conditions,
-- per-tenant number sequences).

-- CreateEnum
CREATE TYPE "CustomerStatus" AS ENUM ('ACTIVE', 'INACTIVE');

-- CreateEnum
CREATE TYPE "Gender" AS ENUM ('MALE', 'FEMALE');

-- CreateEnum
CREATE TYPE "BloodGroup" AS ENUM ('A_POS', 'A_NEG', 'B_POS', 'B_NEG', 'AB_POS', 'AB_NEG', 'O_POS', 'O_NEG');

-- CreateEnum
CREATE TYPE "PreferredLanguage" AS ENUM ('SINHALA', 'TAMIL', 'ENGLISH');

-- CreateEnum
CREATE TYPE "DrivingConditionType" AS ENUM ('HEARING_IMPAIRMENT', 'MONOCULAR_VISION', 'PHYSICAL_DISABILITY', 'OTHER');

-- CreateTable
CREATE TABLE "tenant_sequences" (
    "tenantId" UUID NOT NULL,
    "key" TEXT NOT NULL,
    "nextValue" INTEGER NOT NULL,

    CONSTRAINT "tenant_sequences_pkey" PRIMARY KEY ("tenantId","key")
);

-- CreateTable
CREATE TABLE "customers" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "registeredBranchId" UUID NOT NULL,
    "customerNumber" TEXT NOT NULL,
    "lastName" TEXT NOT NULL,
    "otherNames" TEXT NOT NULL,
    "nameWithInitials" TEXT NOT NULL,
    "nicNumber" TEXT,
    "nicKey" TEXT,
    "passportNumber" TEXT,
    "passportCountry" CHAR(2),
    "dateOfBirth" DATE NOT NULL,
    "gender" "Gender" NOT NULL,
    "heightCm" INTEGER,
    "bloodGroup" "BloodGroup",
    "phone" TEXT NOT NULL,
    "email" TEXT,
    "addressLine1" TEXT NOT NULL,
    "addressLine2" TEXT,
    "city" TEXT NOT NULL,
    "district" "District" NOT NULL,
    "postalCode" TEXT,
    "nationality" CHAR(2) NOT NULL DEFAULT 'LK',
    "preferredLanguage" "PreferredLanguage",
    "status" "CustomerStatus" NOT NULL DEFAULT 'ACTIVE',
    "deactivatedAt" TIMESTAMP(3),
    "deactivatedByTenantUserId" UUID,
    "deactivationReason" TEXT,
    "createdByTenantUserId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "customers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_driving_conditions" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "customerId" UUID NOT NULL,
    "type" "DrivingConditionType" NOT NULL,
    "note" TEXT,
    "createdByTenantUserId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "customer_driving_conditions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "customers_tenantId_registeredBranchId_status_createdAt_idx" ON "customers"("tenantId", "registeredBranchId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "customers_tenantId_status_createdAt_idx" ON "customers"("tenantId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "customers_tenantId_status_lastName_idx" ON "customers"("tenantId", "status", "lastName");

-- CreateIndex
CREATE INDEX "customers_tenantId_phone_idx" ON "customers"("tenantId", "phone");

-- CreateIndex
CREATE INDEX "customers_tenantId_passportNumber_idx" ON "customers"("tenantId", "passportNumber");

-- CreateIndex
CREATE INDEX "customers_tenantId_createdByTenantUserId_idx" ON "customers"("tenantId", "createdByTenantUserId");

-- CreateIndex
CREATE INDEX "customers_tenantId_deactivatedByTenantUserId_idx" ON "customers"("tenantId", "deactivatedByTenantUserId");

-- CreateIndex
CREATE UNIQUE INDEX "customers_tenantId_id_key" ON "customers"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "customers_tenantId_customerNumber_key" ON "customers"("tenantId", "customerNumber");

-- CreateIndex
CREATE UNIQUE INDEX "customers_tenantId_nicKey_key" ON "customers"("tenantId", "nicKey");

-- CreateIndex
CREATE UNIQUE INDEX "customers_tenantId_passportCountry_passportNumber_key" ON "customers"("tenantId", "passportCountry", "passportNumber");

-- CreateIndex
CREATE INDEX "customer_driving_conditions_tenantId_createdByTenantUserId_idx" ON "customer_driving_conditions"("tenantId", "createdByTenantUserId");

-- CreateIndex
CREATE UNIQUE INDEX "customer_driving_conditions_tenantId_customerId_type_key" ON "customer_driving_conditions"("tenantId", "customerId", "type");

-- AddForeignKey
ALTER TABLE "tenant_sequences" ADD CONSTRAINT "tenant_sequences_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customers" ADD CONSTRAINT "customers_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customers" ADD CONSTRAINT "customers_tenantId_registeredBranchId_fkey" FOREIGN KEY ("tenantId", "registeredBranchId") REFERENCES "branches"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customers" ADD CONSTRAINT "customers_tenantId_deactivatedByTenantUserId_fkey" FOREIGN KEY ("tenantId", "deactivatedByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customers" ADD CONSTRAINT "customers_tenantId_createdByTenantUserId_fkey" FOREIGN KEY ("tenantId", "createdByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_driving_conditions" ADD CONSTRAINT "customer_driving_conditions_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_driving_conditions" ADD CONSTRAINT "customer_driving_conditions_tenantId_customerId_fkey" FOREIGN KEY ("tenantId", "customerId") REFERENCES "customers"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_driving_conditions" ADD CONSTRAINT "customer_driving_conditions_tenantId_createdByTenantUserId_fkey" FOREIGN KEY ("tenantId", "createdByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Hand-written invariants
-- ---------------------------------------------------------------------------

ALTER TABLE "tenant_sequences" ADD CONSTRAINT "tenant_sequences_values"
  CHECK ("nextValue" >= 1 AND char_length("key") BETWEEN 1 AND 50);

-- Identity: at least one of NIC/passport; each stored in normalized form.
ALTER TABLE "customers" ADD CONSTRAINT "customers_identity"
  CHECK (
    ("nicKey" IS NOT NULL OR "passportNumber" IS NOT NULL)
    AND (("nicNumber" IS NULL) = ("nicKey" IS NULL))
    AND (("passportNumber" IS NULL) = ("passportCountry" IS NULL))
    AND ("nicNumber" IS NULL OR "nicNumber" ~ '^([0-9]{9}[VX]|[0-9]{12})$')
    AND ("nicKey" IS NULL OR "nicKey" ~ '^(19|20)[0-9]{10}$')
    AND ("passportNumber" IS NULL OR "passportNumber" ~ '^[A-Z0-9]{5,20}$')
    AND ("passportCountry" IS NULL OR "passportCountry" ~ '^[A-Z]{2}$')
  );

ALTER TABLE "customers" ADD CONSTRAINT "customers_profile"
  CHECK (
    "customerNumber" ~ '^CUS-[0-9]{6,}$'
    AND char_length("lastName") BETWEEN 1 AND 100
    AND char_length("otherNames") BETWEEN 1 AND 150
    AND char_length("nameWithInitials") BETWEEN 1 AND 150
    AND ("heightCm" IS NULL OR "heightCm" BETWEEN 50 AND 250)
    AND "phone" ~ '^\+[1-9][0-9]{7,14}$'
    AND ("email" IS NULL OR ("email" = lower("email") AND char_length("email") BETWEEN 3 AND 254))
    AND char_length("addressLine1") BETWEEN 1 AND 200
    AND ("addressLine2" IS NULL OR char_length("addressLine2") BETWEEN 1 AND 200)
    AND char_length("city") BETWEEN 1 AND 100
    AND ("postalCode" IS NULL OR "postalCode" ~ '^[0-9]{5}$')
    AND "nationality" ~ '^[A-Z]{2}$'
  );

-- Deactivation fields are set exactly while INACTIVE.
ALTER TABLE "customers" ADD CONSTRAINT "customers_status"
  CHECK (
    ("status" = 'INACTIVE') = ("deactivatedAt" IS NOT NULL)
    AND (("deactivatedAt" IS NULL) = ("deactivatedByTenantUserId" IS NULL))
    AND (("deactivatedAt" IS NULL) = ("deactivationReason" IS NULL))
    AND ("deactivationReason" IS NULL OR char_length("deactivationReason") BETWEEN 1 AND 500)
  );

ALTER TABLE "customer_driving_conditions" ADD CONSTRAINT "customer_driving_conditions_note"
  CHECK ("note" IS NULL OR char_length("note") BETWEEN 1 AND 200);
