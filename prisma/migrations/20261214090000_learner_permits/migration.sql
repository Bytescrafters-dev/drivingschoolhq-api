-- CreateEnum
CREATE TYPE "LearnerPermitIssuanceType" AS ENUM ('INITIAL', 'ADDITIONAL_CLASS', 'EXTENSION', 'REPLACEMENT', 'REISSUE');

-- CreateEnum
CREATE TYPE "LearnerPermitStatus" AS ENUM ('RECORDED', 'SUPERSEDED', 'CANCELLED', 'REVOKED', 'VOIDED');

-- CreateEnum
CREATE TYPE "LearnerPermitEntitlementStatus" AS ENUM ('RECORDED', 'SUPERSEDED', 'CANCELLED', 'REVOKED', 'VOIDED');

-- CreateEnum
CREATE TYPE "LearnerPeriodContinuity" AS ENUM ('NEW_PERIOD', 'CONTINUED', 'UNCONFIRMED');

-- CreateEnum
CREATE TYPE "LearnerPermitEventKind" AS ENUM ('RECORDED', 'ENTITLEMENT_ADDED', 'SUPERSEDED', 'CONTINUITY_CONFIRMED', 'RECONFIRMED', 'STATUS_RECORDED', 'CORRECTED', 'VOIDED', 'FILE_ATTACHED');

-- AlterEnum
ALTER TYPE "PackagePriceReason" ADD VALUE IF NOT EXISTS 'LEARNER_PERMIT_FEE';

-- AlterTable
ALTER TABLE "application_package_price_revisions" ADD COLUMN     "learnerPermitId" UUID;

-- CreateTable
CREATE TABLE "learner_permits" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "applicationId" UUID NOT NULL,
    "applicationStageId" UUID NOT NULL,
    "permitNumber" TEXT,
    "issuedDate" DATE NOT NULL,
    "expiryDate" DATE NOT NULL,
    "issuingOffice" TEXT,
    "issuanceType" "LearnerPermitIssuanceType" NOT NULL,
    "previousPermitId" UUID,
    "status" "LearnerPermitStatus" NOT NULL DEFAULT 'RECORDED',
    "statusEffectiveDate" DATE,
    "statusReason" TEXT,
    "statusReference" TEXT,
    "statusRecordedAt" TIMESTAMP(3),
    "statusRecordedByTenantUserId" UUID,
    "prerequisiteReconciliationReason" TEXT,
    "fileId" UUID,
    "notes" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "clientRequestId" UUID,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "recordedByTenantUserId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "learner_permits_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "learner_permit_entitlements" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "applicationId" UUID NOT NULL,
    "permitId" UUID NOT NULL,
    "applicationVehicleClassId" UUID NOT NULL,
    "entitlementIssuedDate" DATE NOT NULL,
    "entitlementExpiryDate" DATE,
    "continuity" "LearnerPeriodContinuity" NOT NULL,
    "recognisedLearnerSinceDate" DATE,
    "continuityReference" TEXT,
    "continuityConfirmedAt" TIMESTAMP(3),
    "continuityConfirmedByTenantUserId" UUID,
    "previousEntitlementId" UUID,
    "isCurrent" BOOLEAN NOT NULL,
    "status" "LearnerPermitEntitlementStatus" NOT NULL DEFAULT 'RECORDED',
    "statusEffectiveDate" DATE,
    "statusRecordedAt" TIMESTAMP(3),
    "officialRestrictions" TEXT,
    "notes" TEXT,
    "confirmedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "version" INTEGER NOT NULL DEFAULT 1,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "recordedByTenantUserId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "learner_permit_entitlements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "learner_permit_events" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "applicationId" UUID NOT NULL,
    "permitId" UUID NOT NULL,
    "entitlementId" UUID,
    "kind" "LearnerPermitEventKind" NOT NULL,
    "previous" JSONB,
    "next" JSONB,
    "notes" TEXT,
    "fileId" UUID,
    "actorTenantUserId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "learner_permit_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "learner_permits_application_idx" ON "learner_permits"("tenantId", "applicationId", "issuedDate");

-- CreateIndex
CREATE INDEX "learner_permits_previous_idx" ON "learner_permits"("tenantId", "applicationId", "previousPermitId");

-- CreateIndex
CREATE INDEX "learner_permits_stage_idx" ON "learner_permits"("tenantId", "applicationId", "applicationStageId");

-- CreateIndex
CREATE INDEX "learner_permits_file_idx" ON "learner_permits"("tenantId", "fileId");

-- CreateIndex
CREATE INDEX "learner_permits_recorded_by_idx" ON "learner_permits"("tenantId", "recordedByTenantUserId");

-- CreateIndex
CREATE INDEX "learner_permits_status_by_idx" ON "learner_permits"("tenantId", "statusRecordedByTenantUserId");

-- CreateIndex
CREATE UNIQUE INDEX "learner_permits_tenantId_applicationId_id_key" ON "learner_permits"("tenantId", "applicationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "learner_permits_request_key" ON "learner_permits"("tenantId", "clientRequestId");

-- CreateIndex
CREATE INDEX "learner_entitlements_permit_idx" ON "learner_permit_entitlements"("tenantId", "applicationId", "permitId");

-- CreateIndex
CREATE INDEX "learner_entitlements_class_idx" ON "learner_permit_entitlements"("tenantId", "applicationId", "applicationVehicleClassId");

-- CreateIndex
CREATE INDEX "learner_entitlements_recorded_by_idx" ON "learner_permit_entitlements"("tenantId", "recordedByTenantUserId");

-- CreateIndex
CREATE INDEX "learner_entitlements_continuity_by_idx" ON "learner_permit_entitlements"("tenantId", "continuityConfirmedByTenantUserId");

-- CreateIndex
CREATE UNIQUE INDEX "learner_permit_entitlements_tenantId_applicationId_id_key" ON "learner_permit_entitlements"("tenantId", "applicationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "learner_entitlements_class_id_key" ON "learner_permit_entitlements"("tenantId", "applicationId", "applicationVehicleClassId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "learner_entitlements_previous_key" ON "learner_permit_entitlements"("tenantId", "applicationId", "applicationVehicleClassId", "previousEntitlementId");

-- CreateIndex
CREATE INDEX "learner_permit_events_permit_idx" ON "learner_permit_events"("tenantId", "applicationId", "permitId", "createdAt");

-- CreateIndex
CREATE INDEX "learner_permit_events_entitlement_idx" ON "learner_permit_events"("tenantId", "applicationId", "entitlementId");

-- CreateIndex
CREATE INDEX "learner_permit_events_file_idx" ON "learner_permit_events"("tenantId", "fileId");

-- CreateIndex
CREATE INDEX "learner_permit_events_actor_idx" ON "learner_permit_events"("tenantId", "actorTenantUserId");

-- AddForeignKey
ALTER TABLE "application_package_price_revisions" ADD CONSTRAINT "package_price_revisions_learner_permit_fkey" FOREIGN KEY ("tenantId", "applicationId", "learnerPermitId") REFERENCES "learner_permits"("tenantId", "applicationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "learner_permits" ADD CONSTRAINT "learner_permits_tenantId_applicationId_fkey" FOREIGN KEY ("tenantId", "applicationId") REFERENCES "licence_applications"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "learner_permits" ADD CONSTRAINT "learner_permits_stage_fkey" FOREIGN KEY ("tenantId", "applicationId", "applicationStageId") REFERENCES "application_stages"("tenantId", "applicationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "learner_permits" ADD CONSTRAINT "learner_permits_previous_fkey" FOREIGN KEY ("tenantId", "applicationId", "previousPermitId") REFERENCES "learner_permits"("tenantId", "applicationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "learner_permits" ADD CONSTRAINT "learner_permits_status_by_fkey" FOREIGN KEY ("tenantId", "statusRecordedByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "learner_permits" ADD CONSTRAINT "learner_permits_file_fkey" FOREIGN KEY ("tenantId", "fileId") REFERENCES "stored_files"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "learner_permits" ADD CONSTRAINT "learner_permits_recorded_by_fkey" FOREIGN KEY ("tenantId", "recordedByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "learner_permit_entitlements" ADD CONSTRAINT "learner_permit_entitlements_tenantId_applicationId_fkey" FOREIGN KEY ("tenantId", "applicationId") REFERENCES "licence_applications"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "learner_permit_entitlements" ADD CONSTRAINT "learner_entitlements_permit_fkey" FOREIGN KEY ("tenantId", "applicationId", "permitId") REFERENCES "learner_permits"("tenantId", "applicationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "learner_permit_entitlements" ADD CONSTRAINT "learner_entitlements_class_fkey" FOREIGN KEY ("tenantId", "applicationId", "applicationVehicleClassId") REFERENCES "application_vehicle_classes"("tenantId", "applicationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "learner_permit_entitlements" ADD CONSTRAINT "learner_entitlements_continuity_by_fkey" FOREIGN KEY ("tenantId", "continuityConfirmedByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "learner_permit_entitlements" ADD CONSTRAINT "learner_entitlements_previous_fkey" FOREIGN KEY ("tenantId", "applicationId", "applicationVehicleClassId", "previousEntitlementId") REFERENCES "learner_permit_entitlements"("tenantId", "applicationId", "applicationVehicleClassId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "learner_permit_entitlements" ADD CONSTRAINT "learner_entitlements_recorded_by_fkey" FOREIGN KEY ("tenantId", "recordedByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "learner_permit_events" ADD CONSTRAINT "learner_permit_events_tenantId_applicationId_fkey" FOREIGN KEY ("tenantId", "applicationId") REFERENCES "licence_applications"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "learner_permit_events" ADD CONSTRAINT "learner_permit_events_permit_fkey" FOREIGN KEY ("tenantId", "applicationId", "permitId") REFERENCES "learner_permits"("tenantId", "applicationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "learner_permit_events" ADD CONSTRAINT "learner_permit_events_entitlement_fkey" FOREIGN KEY ("tenantId", "applicationId", "entitlementId") REFERENCES "learner_permit_entitlements"("tenantId", "applicationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "learner_permit_events" ADD CONSTRAINT "learner_permit_events_file_fkey" FOREIGN KEY ("tenantId", "fileId") REFERENCES "stored_files"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "learner_permit_events" ADD CONSTRAINT "learner_permit_events_actor_fkey" FOREIGN KEY ("tenantId", "actorTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- =============================================================================
-- Hand-written invariants (not expressible in the Prisma schema)
-- =============================================================================

ALTER TABLE "learner_permits" ADD CONSTRAINT "learner_permits_values_chk" CHECK (
  "expiryDate" > "issuedDate"
  AND "version" >= 1
  AND ("previousPermitId" IS NULL OR "previousPermitId" <> "id")
  -- Subsequent documents follow an earlier one; an initial one follows none.
  AND (("issuanceType" IN ('EXTENSION', 'REPLACEMENT', 'REISSUE')) <= ("previousPermitId" IS NOT NULL))
  AND ("issuanceType" <> 'INITIAL' OR "previousPermitId" IS NULL)
  -- Status details exist exactly when the status changed.
  AND (("status" = 'RECORDED') = ("statusRecordedAt" IS NULL))
  AND (("statusRecordedAt" IS NULL) = ("statusRecordedByTenantUserId" IS NULL))
  AND ("status" NOT IN ('CANCELLED', 'REVOKED', 'VOIDED') OR "statusReason" IS NOT NULL)
  AND ("status" IN ('CANCELLED', 'REVOKED') OR ("statusEffectiveDate" IS NULL AND "statusReference" IS NULL))
  AND ("permitNumber" IS NULL OR char_length("permitNumber") BETWEEN 1 AND 50)
  AND ("issuingOffice" IS NULL OR char_length("issuingOffice") BETWEEN 1 AND 200)
  AND ("notes" IS NULL OR char_length("notes") BETWEEN 1 AND 1000)
  AND ("statusReason" IS NULL OR char_length("statusReason") BETWEEN 1 AND 500)
  AND ("statusReference" IS NULL OR char_length("statusReference") BETWEEN 1 AND 100)
  AND ("prerequisiteReconciliationReason" IS NULL OR char_length("prerequisiteReconciliationReason") BETWEEN 1 AND 500)
);

-- Never deleted; identity and lineage never change; a status other than
-- RECORDED is final.
CREATE FUNCTION learner_permit_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'learner_permits rows cannot be deleted';
  END IF;
  IF NEW."tenantId" <> OLD."tenantId"
     OR NEW."applicationId" <> OLD."applicationId"
     OR NEW."applicationStageId" <> OLD."applicationStageId"
     OR NEW."issuanceType" <> OLD."issuanceType"
     OR NEW."recordedByTenantUserId" <> OLD."recordedByTenantUserId"
     OR NEW."previousPermitId" IS DISTINCT FROM OLD."previousPermitId" THEN
    RAISE EXCEPTION 'learner permit % keeps its application and lineage', OLD."id";
  END IF;
  IF OLD."status" <> 'RECORDED' AND NEW."status" <> OLD."status" THEN
    RAISE EXCEPTION 'learner permit % status % is final', OLD."id", OLD."status";
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "learner_permits_guard"
  BEFORE UPDATE OR DELETE ON "learner_permits"
  FOR EACH ROW EXECUTE FUNCTION learner_permit_guard();

ALTER TABLE "learner_permit_entitlements" ADD CONSTRAINT "learner_entitlements_values_chk" CHECK (
  "version" >= 1
  AND ("entitlementExpiryDate" IS NULL OR "entitlementExpiryDate" >= "entitlementIssuedDate")
  AND (("continuity" = 'UNCONFIRMED') = ("recognisedLearnerSinceDate" IS NULL))
  AND ("continuity" <> 'NEW_PERIOD' OR "recognisedLearnerSinceDate" = "entitlementIssuedDate")
  AND ("continuity" <> 'CONTINUED'
       OR ("recognisedLearnerSinceDate" <= "entitlementIssuedDate" AND "continuityReference" IS NOT NULL))
  AND (("continuityConfirmedAt" IS NULL) = ("continuityConfirmedByTenantUserId" IS NULL))
  AND NOT ("isCurrent" AND "status" IN ('SUPERSEDED', 'VOIDED'))
  AND (("status" = 'RECORDED') = ("statusRecordedAt" IS NULL))
  AND ("status" IN ('CANCELLED', 'REVOKED') OR "statusEffectiveDate" IS NULL)
  AND ("previousEntitlementId" IS NULL OR "previousEntitlementId" <> "id")
  AND ("continuityReference" IS NULL OR char_length("continuityReference") BETWEEN 1 AND 200)
  AND ("officialRestrictions" IS NULL OR char_length("officialRestrictions") BETWEEN 1 AND 500)
  AND ("notes" IS NULL OR char_length("notes") BETWEEN 1 AND 1000)
);

-- At most one designated current entitlement per application class.
CREATE UNIQUE INDEX "learner_entitlements_current_key"
  ON "learner_permit_entitlements"("applicationVehicleClassId")
  WHERE "isCurrent";

-- Never deleted; identity and lineage never change; a record that stopped
-- being current never becomes current again; a non-RECORDED status is final.
CREATE FUNCTION learner_entitlement_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'learner_permit_entitlements rows cannot be deleted';
  END IF;
  IF NEW."tenantId" <> OLD."tenantId"
     OR NEW."applicationId" <> OLD."applicationId"
     OR NEW."permitId" <> OLD."permitId"
     OR NEW."applicationVehicleClassId" <> OLD."applicationVehicleClassId"
     OR NEW."recordedByTenantUserId" <> OLD."recordedByTenantUserId"
     OR NEW."previousEntitlementId" IS DISTINCT FROM OLD."previousEntitlementId" THEN
    RAISE EXCEPTION 'learner permit entitlement % keeps its permit, class and lineage', OLD."id";
  END IF;
  IF NOT OLD."isCurrent" AND NEW."isCurrent" THEN
    RAISE EXCEPTION 'learner permit entitlement % cannot become current again', OLD."id";
  END IF;
  IF OLD."status" <> 'RECORDED' AND NEW."status" <> OLD."status" THEN
    RAISE EXCEPTION 'learner permit entitlement % status % is final', OLD."id", OLD."status";
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "learner_entitlements_guard"
  BEFORE UPDATE OR DELETE ON "learner_permit_entitlements"
  FOR EACH ROW EXECUTE FUNCTION learner_entitlement_guard();

ALTER TABLE "learner_permit_events" ADD CONSTRAINT "learner_permit_events_values_chk" CHECK (
  ("notes" IS NULL OR char_length("notes") BETWEEN 1 AND 1000)
  AND ("kind" NOT IN ('CORRECTED', 'VOIDED', 'STATUS_RECORDED', 'RECONFIRMED') OR "notes" IS NOT NULL)
);

CREATE TRIGGER "learner_permit_events_append_only"
  BEFORE UPDATE OR DELETE ON "learner_permit_events"
  FOR EACH ROW EXECUTE FUNCTION application_finance_prevent_modification();

-- A learner permit fee belongs to exactly one permit, once (the CHECK ties
-- the link to the reason, so the link alone is unique).
ALTER TABLE "application_package_price_revisions" ADD CONSTRAINT "package_price_revisions_learner_permit_chk" CHECK (
  ("reasonCode"::text = 'LEARNER_PERMIT_FEE') = ("learnerPermitId" IS NOT NULL)
);
CREATE UNIQUE INDEX "package_price_revisions_learner_permit_fee_key"
  ON "application_package_price_revisions"("learnerPermitId")
  WHERE "learnerPermitId" IS NOT NULL;
