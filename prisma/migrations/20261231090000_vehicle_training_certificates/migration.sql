-- CreateEnum
CREATE TYPE "VehicleTrainingCertificateStatus" AS ENUM ('RECORDED', 'VOIDED');

-- CreateTable
CREATE TABLE "vehicle_training_certificates" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "vehicleId" UUID NOT NULL,
    "certificateNumber" TEXT,
    "inspectionDate" DATE,
    "issuedDate" DATE NOT NULL,
    "expiryDate" DATE NOT NULL,
    "notes" TEXT,
    "status" "VehicleTrainingCertificateStatus" NOT NULL DEFAULT 'RECORDED',
    "voidReason" TEXT,
    "voidedAt" TIMESTAMP(3),
    "voidedByTenantUserId" UUID,
    "version" INTEGER NOT NULL DEFAULT 1,
    "clientRequestId" UUID NOT NULL,
    "recordedByTenantUserId" UUID NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "vehicle_training_certificates_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "vehicle_training_certificates_tenantId_vehicleId_issuedDate_idx" ON "vehicle_training_certificates"("tenantId", "vehicleId", "issuedDate");

-- CreateIndex
CREATE INDEX "vehicle_training_certificates_tenantId_expiryDate_idx" ON "vehicle_training_certificates"("tenantId", "expiryDate");

-- CreateIndex
CREATE INDEX "vehicle_training_certificates_tenantId_recordedByTenantUser_idx" ON "vehicle_training_certificates"("tenantId", "recordedByTenantUserId");

-- CreateIndex
CREATE INDEX "vehicle_training_certificates_tenantId_voidedByTenantUserId_idx" ON "vehicle_training_certificates"("tenantId", "voidedByTenantUserId");

-- CreateIndex
CREATE UNIQUE INDEX "vehicle_training_certificates_tenantId_id_key" ON "vehicle_training_certificates"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "vehicle_training_certificates_tenantId_clientRequestId_key" ON "vehicle_training_certificates"("tenantId", "clientRequestId");

-- AddForeignKey
ALTER TABLE "vehicle_training_certificates" ADD CONSTRAINT "vehicle_training_certificates_tenantId_vehicleId_fkey" FOREIGN KEY ("tenantId", "vehicleId") REFERENCES "vehicles"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_training_certificates" ADD CONSTRAINT "vehicle_training_certificates_tenantId_voidedByTenantUserI_fkey" FOREIGN KEY ("tenantId", "voidedByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "vehicle_training_certificates" ADD CONSTRAINT "vehicle_training_certificates_tenantId_recordedByTenantUse_fkey" FOREIGN KEY ("tenantId", "recordedByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Dates and texts: expiry on/after issue, inspection on/before issue,
-- bounded nonblank texts; void details present exactly when VOIDED.
ALTER TABLE "vehicle_training_certificates" ADD CONSTRAINT "vehicle_training_certificates_dates_chk" CHECK (
  "expiryDate" >= "issuedDate"
  AND ("inspectionDate" IS NULL OR "inspectionDate" <= "issuedDate")
);
ALTER TABLE "vehicle_training_certificates" ADD CONSTRAINT "vehicle_training_certificates_texts_chk" CHECK (
  ("certificateNumber" IS NULL OR char_length(btrim("certificateNumber")) BETWEEN 1 AND 50)
  AND ("notes" IS NULL OR char_length(btrim("notes")) BETWEEN 1 AND 1000)
  AND ("voidReason" IS NULL OR char_length(btrim("voidReason")) BETWEEN 1 AND 500)
);
ALTER TABLE "vehicle_training_certificates" ADD CONSTRAINT "vehicle_training_certificates_void_chk" CHECK (
  ("status" = 'VOIDED') = ("voidReason" IS NOT NULL AND "voidedAt" IS NOT NULL AND "voidedByTenantUserId" IS NOT NULL)
);
ALTER TABLE "vehicle_training_certificates" ADD CONSTRAINT "vehicle_training_certificates_version_chk" CHECK ("version" >= 1);

-- History: never deleted; a record keeps its vehicle, request and recorder;
-- a voided record is final. Only the school's own vehicles hold certificates.
CREATE FUNCTION vehicle_training_certificate_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'vehicle_training_certificates rows cannot be deleted';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (
      SELECT 1 FROM "vehicles"
      WHERE "id" = NEW."vehicleId" AND "tenantId" = NEW."tenantId"
        AND "ownershipType" = 'TENANT_OWNED'
    ) THEN
      RAISE EXCEPTION 'training certificates are recorded for tenant-owned vehicles only';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."tenantId" <> OLD."tenantId"
     OR NEW."vehicleId" <> OLD."vehicleId"
     OR NEW."clientRequestId" <> OLD."clientRequestId"
     OR NEW."recordedByTenantUserId" <> OLD."recordedByTenantUserId"
     OR NEW."recordedAt" <> OLD."recordedAt" THEN
    RAISE EXCEPTION 'training certificate % keeps its vehicle, request and recorder', OLD."id";
  END IF;
  IF OLD."status" = 'VOIDED' THEN
    RAISE EXCEPTION 'training certificate % was voided and is final', OLD."id";
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "vehicle_training_certificates_guard"
  BEFORE INSERT OR UPDATE OR DELETE ON "vehicle_training_certificates"
  FOR EACH ROW EXECUTE FUNCTION vehicle_training_certificate_guard();
