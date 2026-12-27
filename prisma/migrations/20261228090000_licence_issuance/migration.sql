-- CreateEnum
CREATE TYPE "LicenceIssuanceType" AS ENUM ('TEMPORARY_ENDORSED_LEARNER_PERMIT');

-- CreateEnum
CREATE TYPE "LicenceIssuanceStatus" AS ENUM ('RECORDED', 'VOIDED');

-- CreateEnum
CREATE TYPE "LicenceIssuanceEventKind" AS ENUM ('RECORDED', 'DOCUMENT_ATTACHED', 'CORRECTED', 'VOIDED');

-- AlterTable
ALTER TABLE "application_financial_closures" ADD COLUMN     "licenceIssuanceId" UUID;

-- CreateTable
CREATE TABLE "licence_issuances" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "applicationId" UUID NOT NULL,
    "applicationStageId" UUID NOT NULL,
    "issuanceType" "LicenceIssuanceType" NOT NULL DEFAULT 'TEMPORARY_ENDORSED_LEARNER_PERMIT',
    "issuedDate" DATE NOT NULL,
    "expiryDate" DATE,
    "officialReference" TEXT,
    "notes" TEXT,
    "fileId" UUID,
    "status" "LicenceIssuanceStatus" NOT NULL DEFAULT 'RECORDED',
    "voidedAt" TIMESTAMP(3),
    "voidedByTenantUserId" UUID,
    "voidReason" TEXT,
    "version" INTEGER NOT NULL DEFAULT 1,
    "clientRequestId" UUID,
    "confirmedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "confirmedByTenantUserId" UUID NOT NULL,
    "lastCorrectedAt" TIMESTAMP(3),
    "lastCorrectedByTenantUserId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "licence_issuances_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "licence_issuance_classes" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "applicationId" UUID NOT NULL,
    "issuanceId" UUID NOT NULL,
    "applicationVehicleClassId" UUID NOT NULL,
    "vehicleClassCode" TEXT NOT NULL,
    "practicalTestAttemptId" UUID,
    "learnerPermitEntitlementId" UUID,
    "endorsedDate" DATE,

    CONSTRAINT "licence_issuance_classes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "licence_issuance_events" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "applicationId" UUID NOT NULL,
    "issuanceId" UUID NOT NULL,
    "kind" "LicenceIssuanceEventKind" NOT NULL,
    "previous" JSONB,
    "next" JSONB,
    "notes" TEXT,
    "fileId" UUID,
    "actorTenantUserId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "licence_issuance_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "licence_issuances_stage_idx" ON "licence_issuances"("tenantId", "applicationId", "applicationStageId");

-- CreateIndex
CREATE INDEX "licence_issuances_issued_idx" ON "licence_issuances"("tenantId", "issuedDate");

-- CreateIndex
CREATE INDEX "licence_issuances_file_idx" ON "licence_issuances"("tenantId", "fileId");

-- CreateIndex
CREATE INDEX "licence_issuances_confirmed_by_idx" ON "licence_issuances"("tenantId", "confirmedByTenantUserId");

-- CreateIndex
CREATE INDEX "licence_issuances_voided_by_idx" ON "licence_issuances"("tenantId", "voidedByTenantUserId");

-- CreateIndex
CREATE INDEX "licence_issuances_corrected_by_idx" ON "licence_issuances"("tenantId", "lastCorrectedByTenantUserId");

-- CreateIndex
CREATE UNIQUE INDEX "licence_issuances_tenantId_applicationId_id_key" ON "licence_issuances"("tenantId", "applicationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "licence_issuances_request_key" ON "licence_issuances"("tenantId", "clientRequestId");

-- CreateIndex
CREATE INDEX "licence_issuance_classes_application_class_idx" ON "licence_issuance_classes"("tenantId", "applicationId", "applicationVehicleClassId");

-- CreateIndex
CREATE INDEX "licence_issuance_classes_issuance_idx" ON "licence_issuance_classes"("tenantId", "applicationId", "issuanceId");

-- CreateIndex
CREATE INDEX "licence_issuance_classes_attempt_idx" ON "licence_issuance_classes"("tenantId", "applicationId", "practicalTestAttemptId");

-- CreateIndex
CREATE INDEX "licence_issuance_classes_entitlement_idx" ON "licence_issuance_classes"("tenantId", "applicationId", "applicationVehicleClassId", "learnerPermitEntitlementId");

-- CreateIndex
CREATE UNIQUE INDEX "licence_issuance_classes_class_key" ON "licence_issuance_classes"("issuanceId", "applicationVehicleClassId");

-- CreateIndex
CREATE INDEX "licence_issuance_events_issuance_idx" ON "licence_issuance_events"("tenantId", "applicationId", "issuanceId", "createdAt");

-- CreateIndex
CREATE INDEX "licence_issuance_events_file_idx" ON "licence_issuance_events"("tenantId", "fileId");

-- CreateIndex
CREATE INDEX "licence_issuance_events_actor_idx" ON "licence_issuance_events"("tenantId", "actorTenantUserId");

-- CreateIndex
CREATE INDEX "application_financial_closures_issuance_idx" ON "application_financial_closures"("tenantId", "applicationId", "licenceIssuanceId");

-- AddForeignKey
ALTER TABLE "application_financial_closures" ADD CONSTRAINT "application_financial_closures_issuance_fkey" FOREIGN KEY ("tenantId", "applicationId", "licenceIssuanceId") REFERENCES "licence_issuances"("tenantId", "applicationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "licence_issuances" ADD CONSTRAINT "licence_issuances_tenantId_applicationId_fkey" FOREIGN KEY ("tenantId", "applicationId") REFERENCES "licence_applications"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "licence_issuances" ADD CONSTRAINT "licence_issuances_stage_fkey" FOREIGN KEY ("tenantId", "applicationId", "applicationStageId") REFERENCES "application_stages"("tenantId", "applicationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "licence_issuances" ADD CONSTRAINT "licence_issuances_file_fkey" FOREIGN KEY ("tenantId", "fileId") REFERENCES "stored_files"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "licence_issuances" ADD CONSTRAINT "licence_issuances_voided_by_fkey" FOREIGN KEY ("tenantId", "voidedByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "licence_issuances" ADD CONSTRAINT "licence_issuances_confirmed_by_fkey" FOREIGN KEY ("tenantId", "confirmedByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "licence_issuances" ADD CONSTRAINT "licence_issuances_corrected_by_fkey" FOREIGN KEY ("tenantId", "lastCorrectedByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "licence_issuance_classes" ADD CONSTRAINT "licence_issuance_classes_tenantId_applicationId_fkey" FOREIGN KEY ("tenantId", "applicationId") REFERENCES "licence_applications"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "licence_issuance_classes" ADD CONSTRAINT "licence_issuance_classes_issuance_fkey" FOREIGN KEY ("tenantId", "applicationId", "issuanceId") REFERENCES "licence_issuances"("tenantId", "applicationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "licence_issuance_classes" ADD CONSTRAINT "licence_issuance_classes_class_fkey" FOREIGN KEY ("tenantId", "applicationId", "applicationVehicleClassId") REFERENCES "application_vehicle_classes"("tenantId", "applicationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "licence_issuance_classes" ADD CONSTRAINT "licence_issuance_classes_attempt_fkey" FOREIGN KEY ("tenantId", "applicationId", "practicalTestAttemptId") REFERENCES "practical_test_attempts"("tenantId", "applicationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "licence_issuance_classes" ADD CONSTRAINT "licence_issuance_classes_entitlement_fkey" FOREIGN KEY ("tenantId", "applicationId", "applicationVehicleClassId", "learnerPermitEntitlementId") REFERENCES "learner_permit_entitlements"("tenantId", "applicationId", "applicationVehicleClassId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "licence_issuance_events" ADD CONSTRAINT "licence_issuance_events_tenantId_applicationId_fkey" FOREIGN KEY ("tenantId", "applicationId") REFERENCES "licence_applications"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "licence_issuance_events" ADD CONSTRAINT "licence_issuance_events_issuance_fkey" FOREIGN KEY ("tenantId", "applicationId", "issuanceId") REFERENCES "licence_issuances"("tenantId", "applicationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "licence_issuance_events" ADD CONSTRAINT "licence_issuance_events_file_fkey" FOREIGN KEY ("tenantId", "fileId") REFERENCES "stored_files"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "licence_issuance_events" ADD CONSTRAINT "licence_issuance_events_actor_fkey" FOREIGN KEY ("tenantId", "actorTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ---------------------------------------------------------------------------
-- Hand-written invariants (Chunk 16)
-- ---------------------------------------------------------------------------

-- At most one effective (RECORDED) issuance per application; a voided one
-- stays as history and a new one may follow it.
CREATE UNIQUE INDEX "licence_issuances_recorded_key"
  ON "licence_issuances"("applicationId")
  WHERE "status" = 'RECORDED';

ALTER TABLE "licence_issuances" ADD CONSTRAINT "licence_issuances_values_chk" CHECK (
  ("expiryDate" IS NULL OR "expiryDate" > "issuedDate")
  AND (("status" = 'VOIDED') = ("voidedAt" IS NOT NULL))
  AND (("voidedAt" IS NULL) = ("voidedByTenantUserId" IS NULL))
  AND (("voidedAt" IS NULL) = ("voidReason" IS NULL))
  AND (("lastCorrectedAt" IS NULL) = ("lastCorrectedByTenantUserId" IS NULL))
  AND ("officialReference" IS NULL OR char_length("officialReference") BETWEEN 1 AND 100)
  AND ("notes" IS NULL OR char_length("notes") BETWEEN 1 AND 1000)
  AND ("voidReason" IS NULL OR char_length("voidReason") BETWEEN 1 AND 500)
  AND "version" >= 1
);

-- Never deleted; the application, stage and type never change; VOIDED is final.
CREATE FUNCTION licence_issuance_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'licence_issuances rows cannot be deleted';
  END IF;
  IF NEW."tenantId" <> OLD."tenantId"
     OR NEW."applicationId" <> OLD."applicationId"
     OR NEW."applicationStageId" <> OLD."applicationStageId"
     OR NEW."issuanceType" <> OLD."issuanceType"
     OR NEW."confirmedByTenantUserId" <> OLD."confirmedByTenantUserId"
     OR NEW."confirmedAt" <> OLD."confirmedAt" THEN
    RAISE EXCEPTION 'licence issuance % keeps its application, stage and confirmation', OLD."id";
  END IF;
  IF OLD."status" = 'VOIDED' THEN
    RAISE EXCEPTION 'licence issuance % was voided and is final', OLD."id";
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "licence_issuances_guard"
  BEFORE UPDATE OR DELETE ON "licence_issuances"
  FOR EACH ROW EXECUTE FUNCTION licence_issuance_guard();

-- Issued classes: an immutable snapshot (only the evidence links and the
-- class's own endorsement date may be corrected).
ALTER TABLE "licence_issuance_classes" ADD CONSTRAINT "licence_issuance_classes_values_chk" CHECK (
  char_length("vehicleClassCode") BETWEEN 1 AND 10
);

CREATE FUNCTION licence_issuance_class_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'licence_issuance_classes rows cannot be deleted';
  END IF;
  IF NEW."tenantId" <> OLD."tenantId"
     OR NEW."applicationId" <> OLD."applicationId"
     OR NEW."issuanceId" <> OLD."issuanceId"
     OR NEW."applicationVehicleClassId" <> OLD."applicationVehicleClassId"
     OR NEW."vehicleClassCode" <> OLD."vehicleClassCode" THEN
    RAISE EXCEPTION 'issued class % keeps its issuance and class', OLD."id";
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "licence_issuance_classes_guard"
  BEFORE UPDATE OR DELETE ON "licence_issuance_classes"
  FOR EACH ROW EXECUTE FUNCTION licence_issuance_class_guard();

ALTER TABLE "licence_issuance_events" ADD CONSTRAINT "licence_issuance_events_values_chk" CHECK (
  ("notes" IS NULL OR char_length("notes") BETWEEN 1 AND 1000)
  AND ("kind" NOT IN ('CORRECTED', 'VOIDED') OR "notes" IS NOT NULL)
);

CREATE TRIGGER "licence_issuance_events_append_only"
  BEFORE UPDATE OR DELETE ON "licence_issuance_events"
  FOR EACH ROW EXECUTE FUNCTION application_finance_prevent_modification();

-- A successful completion always closes on issuance evidence (and only it
-- links one). No COMPLETED closure exists before this migration.
ALTER TABLE "application_financial_closures" ADD CONSTRAINT "application_financial_closures_issuance_chk" CHECK (
  ("terminalStatus"::text = 'COMPLETED') = ("licenceIssuanceId" IS NOT NULL)
);
