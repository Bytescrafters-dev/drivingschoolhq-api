-- CreateEnum
CREATE TYPE "MedicalAssessmentStatus" AS ENUM ('SCHEDULED', 'PENDING_RESULT', 'RESULT_RECORDED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "MedicalOutcome" AS ENUM ('FIT', 'FIT_WITH_RESTRICTIONS', 'NOT_FIT', 'FURTHER_ASSESSMENT_REQUIRED', 'UNKNOWN');

-- CreateEnum
CREATE TYPE "MedicalRestrictionType" AS ENUM ('CORRECTIVE_LENSES_REQUIRED', 'HEARING_ASSISTANCE_REQUIRED', 'AUTOMATIC_TRANSMISSION_ONLY', 'ADAPTED_VEHICLE_REQUIRED', 'APPLICANT_OWNED_VEHICLE_REQUIRED', 'FURTHER_AUTHORITY_APPROVAL_REQUIRED', 'OTHER');

-- CreateEnum
CREATE TYPE "MedicalAssessmentEventKind" AS ENUM ('SCHEDULED', 'RESCHEDULED', 'DETAILS_UPDATED', 'MARKED_ATTENDED', 'RESULT_RECORDED', 'CANCELLED', 'CORRECTED');

-- CreateTable
CREATE TABLE "medical_assessments" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "applicationId" UUID NOT NULL,
    "status" "MedicalAssessmentStatus" NOT NULL,
    "scheduledAt" TIMESTAMP(3),
    "appointmentReference" TEXT,
    "provider" TEXT,
    "location" TEXT,
    "assessmentDate" DATE,
    "certificateNumber" TEXT,
    "certificateIssuedDate" DATE,
    "certificateExpiryDate" DATE,
    "restrictionDetailsPending" BOOLEAN NOT NULL DEFAULT false,
    "notes" TEXT,
    "certificateFileId" UUID,
    "supersedesAssessmentId" UUID,
    "correctionReason" TEXT,
    "clientRequestId" UUID,
    "createdByTenantUserId" UUID NOT NULL,
    "resultRecordedAt" TIMESTAMP(3),
    "resultRecordedByTenantUserId" UUID,
    "cancelledAt" TIMESTAMP(3),
    "cancelledByTenantUserId" UUID,
    "cancellationReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "medical_assessments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "medical_assessment_class_results" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "applicationId" UUID NOT NULL,
    "assessmentId" UUID NOT NULL,
    "applicationVehicleClassId" UUID NOT NULL,
    "outcome" "MedicalOutcome" NOT NULL,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "medical_assessment_class_results_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "medical_assessment_restrictions" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "applicationId" UUID NOT NULL,
    "assessmentId" UUID NOT NULL,
    "applicationVehicleClassId" UUID,
    "restrictionType" "MedicalRestrictionType" NOT NULL,
    "instructions" TEXT,
    "authorityReference" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "medical_assessment_restrictions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "medical_assessment_events" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "applicationId" UUID NOT NULL,
    "assessmentId" UUID NOT NULL,
    "kind" "MedicalAssessmentEventKind" NOT NULL,
    "scheduledAt" TIMESTAMP(3),
    "notes" TEXT,
    "actorTenantUserId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "medical_assessment_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "medical_assessments_tenantId_applicationId_status_idx" ON "medical_assessments"("tenantId", "applicationId", "status");

-- CreateIndex
CREATE INDEX "medical_assessments_tenantId_scheduledAt_idx" ON "medical_assessments"("tenantId", "scheduledAt");

-- CreateIndex
CREATE INDEX "medical_assessments_tenantId_certificateFileId_idx" ON "medical_assessments"("tenantId", "certificateFileId");

-- CreateIndex
CREATE INDEX "medical_assessments_tenantId_createdByTenantUserId_idx" ON "medical_assessments"("tenantId", "createdByTenantUserId");

-- CreateIndex
CREATE INDEX "medical_assessments_result_recorded_by_idx" ON "medical_assessments"("tenantId", "resultRecordedByTenantUserId");

-- CreateIndex
CREATE INDEX "medical_assessments_tenantId_cancelledByTenantUserId_idx" ON "medical_assessments"("tenantId", "cancelledByTenantUserId");

-- CreateIndex
CREATE UNIQUE INDEX "medical_assessments_tenantId_applicationId_id_key" ON "medical_assessments"("tenantId", "applicationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "medical_assessments_supersedes_key" ON "medical_assessments"("tenantId", "applicationId", "supersedesAssessmentId");

-- CreateIndex
CREATE UNIQUE INDEX "medical_assessments_tenantId_clientRequestId_key" ON "medical_assessments"("tenantId", "clientRequestId");

-- CreateIndex
CREATE INDEX "medical_class_results_class_idx" ON "medical_assessment_class_results"("tenantId", "applicationId", "applicationVehicleClassId");

-- CreateIndex
CREATE INDEX "medical_class_results_assessment_idx" ON "medical_assessment_class_results"("tenantId", "applicationId", "assessmentId");

-- CreateIndex
CREATE UNIQUE INDEX "medical_assessment_class_results_assessmentId_applicationVe_key" ON "medical_assessment_class_results"("assessmentId", "applicationVehicleClassId");

-- CreateIndex
CREATE INDEX "medical_restrictions_assessment_idx" ON "medical_assessment_restrictions"("tenantId", "applicationId", "assessmentId");

-- CreateIndex
CREATE INDEX "medical_restrictions_class_result_idx" ON "medical_assessment_restrictions"("assessmentId", "applicationVehicleClassId");

-- CreateIndex
CREATE INDEX "medical_events_assessment_idx" ON "medical_assessment_events"("tenantId", "applicationId", "assessmentId", "createdAt");

-- CreateIndex
CREATE INDEX "medical_assessment_events_tenantId_actorTenantUserId_idx" ON "medical_assessment_events"("tenantId", "actorTenantUserId");

-- AddForeignKey
ALTER TABLE "medical_assessments" ADD CONSTRAINT "medical_assessments_tenantId_applicationId_fkey" FOREIGN KEY ("tenantId", "applicationId") REFERENCES "licence_applications"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "medical_assessments" ADD CONSTRAINT "medical_assessments_tenantId_certificateFileId_fkey" FOREIGN KEY ("tenantId", "certificateFileId") REFERENCES "stored_files"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "medical_assessments" ADD CONSTRAINT "medical_assessments_supersedes_fkey" FOREIGN KEY ("tenantId", "applicationId", "supersedesAssessmentId") REFERENCES "medical_assessments"("tenantId", "applicationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "medical_assessments" ADD CONSTRAINT "medical_assessments_tenantId_createdByTenantUserId_fkey" FOREIGN KEY ("tenantId", "createdByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "medical_assessments" ADD CONSTRAINT "medical_assessments_result_recorded_by_fkey" FOREIGN KEY ("tenantId", "resultRecordedByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "medical_assessments" ADD CONSTRAINT "medical_assessments_tenantId_cancelledByTenantUserId_fkey" FOREIGN KEY ("tenantId", "cancelledByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "medical_assessment_class_results" ADD CONSTRAINT "medical_assessment_class_results_tenantId_applicationId_fkey" FOREIGN KEY ("tenantId", "applicationId") REFERENCES "licence_applications"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "medical_assessment_class_results" ADD CONSTRAINT "medical_class_results_assessment_fkey" FOREIGN KEY ("tenantId", "applicationId", "assessmentId") REFERENCES "medical_assessments"("tenantId", "applicationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "medical_assessment_class_results" ADD CONSTRAINT "medical_class_results_class_fkey" FOREIGN KEY ("tenantId", "applicationId", "applicationVehicleClassId") REFERENCES "application_vehicle_classes"("tenantId", "applicationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "medical_assessment_restrictions" ADD CONSTRAINT "medical_assessment_restrictions_tenantId_applicationId_fkey" FOREIGN KEY ("tenantId", "applicationId") REFERENCES "licence_applications"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "medical_assessment_restrictions" ADD CONSTRAINT "medical_restrictions_assessment_fkey" FOREIGN KEY ("tenantId", "applicationId", "assessmentId") REFERENCES "medical_assessments"("tenantId", "applicationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "medical_assessment_restrictions" ADD CONSTRAINT "medical_restrictions_class_result_fkey" FOREIGN KEY ("assessmentId", "applicationVehicleClassId") REFERENCES "medical_assessment_class_results"("assessmentId", "applicationVehicleClassId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "medical_assessment_events" ADD CONSTRAINT "medical_assessment_events_tenantId_applicationId_fkey" FOREIGN KEY ("tenantId", "applicationId") REFERENCES "licence_applications"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "medical_assessment_events" ADD CONSTRAINT "medical_events_assessment_fkey" FOREIGN KEY ("tenantId", "applicationId", "assessmentId") REFERENCES "medical_assessments"("tenantId", "applicationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "medical_assessment_events" ADD CONSTRAINT "medical_assessment_events_tenantId_actorTenantUserId_fkey" FOREIGN KEY ("tenantId", "actorTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- =============================================================================
-- Hand-written invariants (not expressible in the Prisma schema)
-- =============================================================================

ALTER TABLE "medical_assessments" ADD CONSTRAINT "medical_assessments_values_chk" CHECK (
  ("status" <> 'SCHEDULED' OR "scheduledAt" IS NOT NULL)
  -- A recorded result has its date and who recorded it, and only then.
  AND ("status" = 'RESULT_RECORDED') = ("assessmentDate" IS NOT NULL)
  AND ("status" = 'RESULT_RECORDED') = ("resultRecordedAt" IS NOT NULL)
  AND ("resultRecordedAt" IS NULL) = ("resultRecordedByTenantUserId" IS NULL)
  AND ("status" = 'RESULT_RECORDED' OR (
    "certificateNumber" IS NULL AND "certificateIssuedDate" IS NULL
    AND "certificateExpiryDate" IS NULL AND "certificateFileId" IS NULL
    AND NOT "restrictionDetailsPending"))
  AND ("status" = 'CANCELLED') = ("cancelledAt" IS NOT NULL)
  AND ("cancelledAt" IS NULL) = ("cancelledByTenantUserId" IS NULL)
  AND ("cancelledAt" IS NULL) = ("cancellationReason" IS NULL)
  AND ("certificateExpiryDate" IS NULL OR "certificateIssuedDate" IS NULL
       OR "certificateExpiryDate" >= "certificateIssuedDate")
  -- A correction is a recorded result with a reason, never itself.
  AND ("supersedesAssessmentId" IS NULL) = ("correctionReason" IS NULL)
  AND ("supersedesAssessmentId" IS NULL OR (
    "status" = 'RESULT_RECORDED' AND "supersedesAssessmentId" <> "id"))
  AND ("appointmentReference" IS NULL OR char_length("appointmentReference") BETWEEN 1 AND 100)
  AND ("provider" IS NULL OR char_length("provider") BETWEEN 1 AND 200)
  AND ("location" IS NULL OR char_length("location") BETWEEN 1 AND 200)
  AND ("certificateNumber" IS NULL OR char_length("certificateNumber") BETWEEN 1 AND 100)
  AND ("notes" IS NULL OR char_length("notes") BETWEEN 1 AND 500)
  AND ("correctionReason" IS NULL OR char_length("correctionReason") BETWEEN 1 AND 500)
  AND ("cancellationReason" IS NULL OR char_length("cancellationReason") BETWEEN 1 AND 500)
);

ALTER TABLE "medical_assessment_class_results" ADD CONSTRAINT "medical_class_results_values_chk" CHECK (
  "notes" IS NULL OR char_length("notes") BETWEEN 1 AND 500
);

ALTER TABLE "medical_assessment_restrictions" ADD CONSTRAINT "medical_restrictions_values_chk" CHECK (
  ("restrictionType" <> 'OTHER' OR "instructions" IS NOT NULL)
  AND ("instructions" IS NULL OR char_length("instructions") BETWEEN 1 AND 1000)
  AND ("authorityReference" IS NULL OR char_length("authorityReference") BETWEEN 1 AND 200)
);

ALTER TABLE "medical_assessment_events" ADD CONSTRAINT "medical_events_values_chk" CHECK (
  ("notes" IS NULL OR char_length("notes") BETWEEN 1 AND 500)
  AND ("kind" NOT IN ('CANCELLED', 'CORRECTED') OR "notes" IS NOT NULL)
);

-- Assessments are never deleted, and are frozen once their result is
-- recorded or they are cancelled (corrections supersede with a new record).
CREATE FUNCTION medical_assessment_prevent_modification() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'medical_assessments rows cannot be deleted';
  END IF;
  IF OLD."status" IN ('RESULT_RECORDED', 'CANCELLED') THEN
    RAISE EXCEPTION 'medical assessment % is final (% rejected)', OLD."id", TG_OP;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "medical_assessments_final"
  BEFORE UPDATE OR DELETE ON "medical_assessments"
  FOR EACH ROW EXECUTE FUNCTION medical_assessment_prevent_modification();

CREATE TRIGGER "medical_class_results_append_only"
  BEFORE UPDATE OR DELETE ON "medical_assessment_class_results"
  FOR EACH ROW EXECUTE FUNCTION application_finance_prevent_modification();
CREATE TRIGGER "medical_restrictions_append_only"
  BEFORE UPDATE OR DELETE ON "medical_assessment_restrictions"
  FOR EACH ROW EXECUTE FUNCTION application_finance_prevent_modification();
CREATE TRIGGER "medical_events_append_only"
  BEFORE UPDATE OR DELETE ON "medical_assessment_events"
  FOR EACH ROW EXECUTE FUNCTION application_finance_prevent_modification();

-- Class results and restrictions are written only together with their
-- assessment's result: the parent must be RESULT_RECORDED and recorded (or
-- created) in this same transaction, so a frozen assessment never gains rows.
CREATE FUNCTION medical_result_rows_guard() RETURNS trigger AS $$
DECLARE
  parent_status "MedicalAssessmentStatus";
  parent_xmin text;
BEGIN
  SELECT "status", xmin::text INTO parent_status, parent_xmin
    FROM "medical_assessments" WHERE "id" = NEW."assessmentId";
  IF parent_status IS DISTINCT FROM 'RESULT_RECORDED'
     OR parent_xmin <> (txid_current() % 4294967296)::text THEN
    RAISE EXCEPTION '% rows can only be added while recording the result of assessment %',
      TG_TABLE_NAME, NEW."assessmentId";
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "medical_class_results_with_result"
  BEFORE INSERT ON "medical_assessment_class_results"
  FOR EACH ROW EXECUTE FUNCTION medical_result_rows_guard();
CREATE TRIGGER "medical_restrictions_with_result"
  BEFORE INSERT ON "medical_assessment_restrictions"
  FOR EACH ROW EXECUTE FUNCTION medical_result_rows_guard();
