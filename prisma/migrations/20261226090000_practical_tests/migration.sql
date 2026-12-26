-- CreateEnum
CREATE TYPE "PracticalTestAttemptStatus" AS ENUM ('SCHEDULED', 'AWAITING_RESULT', 'COMPLETED', 'ABSENT', 'CANCELLED', 'NOT_CONDUCTED');

-- CreateEnum
CREATE TYPE "PracticalTestResult" AS ENUM ('PASSED', 'FAILED');

-- CreateEnum
CREATE TYPE "PracticalTestAttendance" AS ENUM ('PENDING', 'PRESENT', 'ABSENT');

-- CreateEnum
CREATE TYPE "PracticalTestVehicleSource" AS ENUM ('SCHOOL_MANAGED', 'EXTERNAL', 'CUSTOMER_OWNED', 'NOT_RECORDED');

-- CreateEnum
CREATE TYPE "PracticalTestReviewReason" AS ENUM ('VEHICLE_REQUIREMENT_UNMET', 'READINESS_NOT_MET', 'APPLICATION_NOT_ACTIVE', 'OTHER');

-- CreateEnum
CREATE TYPE "PracticalTestEventKind" AS ENUM ('SCHEDULED', 'RESCHEDULED', 'DETAILS_UPDATED', 'CANCELLED', 'CHECKED_IN', 'ABSENT', 'CONDUCTED', 'NOT_CONDUCTED', 'VEHICLE_SELECTED', 'RESULT_RECORDED', 'RESULT_CORRECTED', 'REVIEW_RAISED', 'REVIEW_RESOLVED');

-- AlterEnum
ALTER TYPE "PackagePriceReason" ADD VALUE IF NOT EXISTS 'PRACTICAL_TEST_REEXAMINATION_FEE';

-- AlterTable
ALTER TABLE "application_package_price_revisions" ADD COLUMN     "practicalTestAttemptId" UUID;

-- CreateTable
CREATE TABLE "practical_test_attempts" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "applicationId" UUID NOT NULL,
    "applicationVehicleClassId" UUID NOT NULL,
    "applicationStageId" UUID NOT NULL,
    "appointmentNumber" INTEGER NOT NULL,
    "scheduledDate" DATE NOT NULL,
    "reportingTime" TEXT,
    "location" TEXT,
    "examinerName" TEXT,
    "examReference" TEXT,
    "appointmentNotes" TEXT,
    "status" "PracticalTestAttemptStatus" NOT NULL,
    "attendance" "PracticalTestAttendance" NOT NULL DEFAULT 'PENDING',
    "checkedInAt" TIMESTAMP(3),
    "checkedInByTenantUserId" UUID,
    "actualTestDate" DATE,
    "outcomeRecordedAt" TIMESTAMP(3),
    "outcomeRecordedByTenantUserId" UUID,
    "absenceNotes" TEXT,
    "notConductedReason" TEXT,
    "result" "PracticalTestResult",
    "resultReference" TEXT,
    "resultNotes" TEXT,
    "resultRecordedAt" TIMESTAMP(3),
    "resultRecordedByTenantUserId" UUID,
    "vehicleSource" "PracticalTestVehicleSource",
    "vehicleId" UUID,
    "vehicleRegistration" TEXT,
    "vehicleNotes" TEXT,
    "vehicleConfirmedAt" TIMESTAMP(3),
    "reviewReason" "PracticalTestReviewReason",
    "reviewNotes" TEXT,
    "reviewRaisedAt" TIMESTAMP(3),
    "rescheduledFromAttemptId" UUID,
    "cancelledAt" TIMESTAMP(3),
    "cancelledByTenantUserId" UUID,
    "cancellationReason" TEXT,
    "scheduledAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "scheduledByTenantUserId" UUID NOT NULL,
    "lastCorrectedAt" TIMESTAMP(3),
    "lastCorrectedByTenantUserId" UUID,
    "version" INTEGER NOT NULL DEFAULT 1,
    "clientRequestId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "practical_test_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "practical_test_attempt_events" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "applicationId" UUID NOT NULL,
    "attemptId" UUID NOT NULL,
    "kind" "PracticalTestEventKind" NOT NULL,
    "previous" JSONB,
    "next" JSONB,
    "notes" TEXT,
    "actorTenantUserId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "practical_test_attempt_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "practical_test_attempts_date_idx" ON "practical_test_attempts"("tenantId", "scheduledDate");

-- CreateIndex
CREATE INDEX "practical_test_attempts_class_idx" ON "practical_test_attempts"("tenantId", "applicationId", "applicationVehicleClassId", "status");

-- CreateIndex
CREATE INDEX "practical_test_attempts_stage_idx" ON "practical_test_attempts"("tenantId", "applicationId", "applicationStageId");

-- CreateIndex
CREATE INDEX "practical_test_attempts_vehicle_idx" ON "practical_test_attempts"("tenantId", "vehicleId");

-- CreateIndex
CREATE INDEX "practical_test_attempts_checked_in_by_idx" ON "practical_test_attempts"("tenantId", "checkedInByTenantUserId");

-- CreateIndex
CREATE INDEX "practical_test_attempts_outcome_by_idx" ON "practical_test_attempts"("tenantId", "outcomeRecordedByTenantUserId");

-- CreateIndex
CREATE INDEX "practical_test_attempts_result_by_idx" ON "practical_test_attempts"("tenantId", "resultRecordedByTenantUserId");

-- CreateIndex
CREATE INDEX "practical_test_attempts_cancelled_by_idx" ON "practical_test_attempts"("tenantId", "cancelledByTenantUserId");

-- CreateIndex
CREATE INDEX "practical_test_attempts_scheduled_by_idx" ON "practical_test_attempts"("tenantId", "scheduledByTenantUserId");

-- CreateIndex
CREATE INDEX "practical_test_attempts_corrected_by_idx" ON "practical_test_attempts"("tenantId", "lastCorrectedByTenantUserId");

-- CreateIndex
CREATE UNIQUE INDEX "practical_test_attempts_tenantId_applicationId_id_key" ON "practical_test_attempts"("tenantId", "applicationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "practical_test_attempts_applicationVehicleClassId_appointme_key" ON "practical_test_attempts"("applicationVehicleClassId", "appointmentNumber");

-- CreateIndex
CREATE UNIQUE INDEX "practical_test_attempts_rescheduled_from_key" ON "practical_test_attempts"("tenantId", "applicationId", "rescheduledFromAttemptId");

-- CreateIndex
CREATE UNIQUE INDEX "practical_test_attempts_request_key" ON "practical_test_attempts"("tenantId", "clientRequestId", "applicationVehicleClassId");

-- CreateIndex
CREATE INDEX "practical_test_events_attempt_idx" ON "practical_test_attempt_events"("tenantId", "applicationId", "attemptId", "createdAt");

-- CreateIndex
CREATE INDEX "practical_test_events_actor_idx" ON "practical_test_attempt_events"("tenantId", "actorTenantUserId");

-- AddForeignKey
ALTER TABLE "application_package_price_revisions" ADD CONSTRAINT "package_price_revisions_practical_test_fkey" FOREIGN KEY ("tenantId", "applicationId", "practicalTestAttemptId") REFERENCES "practical_test_attempts"("tenantId", "applicationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practical_test_attempts" ADD CONSTRAINT "practical_test_attempts_tenantId_applicationId_fkey" FOREIGN KEY ("tenantId", "applicationId") REFERENCES "licence_applications"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practical_test_attempts" ADD CONSTRAINT "practical_test_attempts_class_fkey" FOREIGN KEY ("tenantId", "applicationId", "applicationVehicleClassId") REFERENCES "application_vehicle_classes"("tenantId", "applicationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practical_test_attempts" ADD CONSTRAINT "practical_test_attempts_stage_fkey" FOREIGN KEY ("tenantId", "applicationId", "applicationStageId") REFERENCES "application_stages"("tenantId", "applicationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practical_test_attempts" ADD CONSTRAINT "practical_test_attempts_checked_in_by_fkey" FOREIGN KEY ("tenantId", "checkedInByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practical_test_attempts" ADD CONSTRAINT "practical_test_attempts_outcome_by_fkey" FOREIGN KEY ("tenantId", "outcomeRecordedByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practical_test_attempts" ADD CONSTRAINT "practical_test_attempts_result_by_fkey" FOREIGN KEY ("tenantId", "resultRecordedByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practical_test_attempts" ADD CONSTRAINT "practical_test_attempts_vehicle_fkey" FOREIGN KEY ("tenantId", "vehicleId") REFERENCES "vehicles"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practical_test_attempts" ADD CONSTRAINT "practical_test_attempts_rescheduled_from_fkey" FOREIGN KEY ("tenantId", "applicationId", "rescheduledFromAttemptId") REFERENCES "practical_test_attempts"("tenantId", "applicationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practical_test_attempts" ADD CONSTRAINT "practical_test_attempts_cancelled_by_fkey" FOREIGN KEY ("tenantId", "cancelledByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practical_test_attempts" ADD CONSTRAINT "practical_test_attempts_scheduled_by_fkey" FOREIGN KEY ("tenantId", "scheduledByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practical_test_attempts" ADD CONSTRAINT "practical_test_attempts_corrected_by_fkey" FOREIGN KEY ("tenantId", "lastCorrectedByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practical_test_attempt_events" ADD CONSTRAINT "practical_test_attempt_events_tenantId_applicationId_fkey" FOREIGN KEY ("tenantId", "applicationId") REFERENCES "licence_applications"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practical_test_attempt_events" ADD CONSTRAINT "practical_test_events_attempt_fkey" FOREIGN KEY ("tenantId", "applicationId", "attemptId") REFERENCES "practical_test_attempts"("tenantId", "applicationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practical_test_attempt_events" ADD CONSTRAINT "practical_test_events_actor_fkey" FOREIGN KEY ("tenantId", "actorTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- =============================================================================
-- Hand-written invariants (not expressible in the Prisma schema)
-- =============================================================================

-- At most one unresolved appointment per requested class.
CREATE UNIQUE INDEX "practical_test_attempts_unresolved_key"
  ON "practical_test_attempts"("applicationVehicleClassId")
  WHERE "status" IN ('SCHEDULED', 'AWAITING_RESULT');

ALTER TABLE "practical_test_attempts" ADD CONSTRAINT "practical_test_attempts_values_chk" CHECK (
  "appointmentNumber" >= 1
  AND "version" >= 1
  AND ("reportingTime" IS NULL OR "reportingTime" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
  -- An official result only on a completed (examined) test.
  AND (("status" = 'COMPLETED') = ("result" IS NOT NULL))
  AND (("result" IS NULL) = ("resultRecordedAt" IS NULL))
  AND (("resultRecordedAt" IS NULL) = ("resultRecordedByTenantUserId" IS NULL))
  -- Examined (awaiting or completed) ⇔ an actual test date.
  AND (("status" IN ('AWAITING_RESULT', 'COMPLETED')) = ("actualTestDate" IS NOT NULL))
  -- Attendance follows the disposition.
  AND ("status" NOT IN ('AWAITING_RESULT', 'COMPLETED', 'NOT_CONDUCTED') OR "attendance" = 'PRESENT')
  AND (("status" = 'ABSENT') = ("attendance" = 'ABSENT'))
  AND (("attendance" = 'PRESENT') = ("checkedInAt" IS NOT NULL))
  AND (("checkedInAt" IS NULL) = ("checkedInByTenantUserId" IS NULL))
  AND (("status" IN ('AWAITING_RESULT', 'COMPLETED', 'ABSENT', 'NOT_CONDUCTED')) = ("outcomeRecordedAt" IS NOT NULL))
  AND (("outcomeRecordedAt" IS NULL) = ("outcomeRecordedByTenantUserId" IS NULL))
  AND ("status" = 'ABSENT' OR "absenceNotes" IS NULL)
  AND (("status" = 'NOT_CONDUCTED') = ("notConductedReason" IS NOT NULL))
  AND ("status" = 'COMPLETED' OR ("resultReference" IS NULL AND "resultNotes" IS NULL))
  -- One vehicle: a school vehicle by reference, others by registration only.
  AND (("vehicleSource" = 'SCHOOL_MANAGED') = ("vehicleId" IS NOT NULL))
  AND ((COALESCE("vehicleSource"::text, 'NOT_RECORDED') <> 'NOT_RECORDED') = ("vehicleRegistration" IS NOT NULL))
  AND ("vehicleSource" IS NOT NULL OR ("vehicleNotes" IS NULL AND "vehicleConfirmedAt" IS NULL))
  -- A completed test always says which vehicle (or explicitly unknown).
  AND ("status" <> 'COMPLETED' OR "vehicleConfirmedAt" IS NOT NULL)
  -- A review is only ever about a completed test.
  AND ("reviewReason" IS NULL OR "status" = 'COMPLETED')
  AND (("reviewReason" IS NULL) = ("reviewRaisedAt" IS NULL))
  AND ("reviewReason" IS NOT NULL OR "reviewNotes" IS NULL)
  AND (("status" = 'CANCELLED') = ("cancelledAt" IS NOT NULL))
  AND (("cancelledAt" IS NULL) = ("cancelledByTenantUserId" IS NULL))
  AND (("cancelledAt" IS NULL) = ("cancellationReason" IS NULL))
  AND (("lastCorrectedAt" IS NULL) = ("lastCorrectedByTenantUserId" IS NULL))
  AND ("rescheduledFromAttemptId" IS NULL OR "rescheduledFromAttemptId" <> "id")
  AND ("location" IS NULL OR char_length("location") BETWEEN 1 AND 200)
  AND ("examinerName" IS NULL OR char_length("examinerName") BETWEEN 1 AND 120)
  AND ("examReference" IS NULL OR char_length("examReference") BETWEEN 1 AND 100)
  AND ("appointmentNotes" IS NULL OR char_length("appointmentNotes") BETWEEN 1 AND 500)
  AND ("absenceNotes" IS NULL OR char_length("absenceNotes") BETWEEN 1 AND 500)
  AND ("notConductedReason" IS NULL OR char_length("notConductedReason") BETWEEN 1 AND 500)
  AND ("resultReference" IS NULL OR char_length("resultReference") BETWEEN 1 AND 100)
  AND ("resultNotes" IS NULL OR char_length("resultNotes") BETWEEN 1 AND 500)
  AND ("vehicleRegistration" IS NULL OR char_length("vehicleRegistration") BETWEEN 1 AND 20)
  AND ("vehicleNotes" IS NULL OR char_length("vehicleNotes") BETWEEN 1 AND 300)
  AND ("reviewNotes" IS NULL OR char_length("reviewNotes") BETWEEN 1 AND 500)
  AND ("cancellationReason" IS NULL OR char_length("cancellationReason") BETWEEN 1 AND 500)
);

-- Never deleted; identity, class and ordering never change.
CREATE FUNCTION practical_test_attempt_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'practical_test_attempts rows cannot be deleted';
  END IF;
  IF NEW."applicationId" <> OLD."applicationId"
     OR NEW."applicationVehicleClassId" <> OLD."applicationVehicleClassId"
     OR NEW."applicationStageId" <> OLD."applicationStageId"
     OR NEW."appointmentNumber" <> OLD."appointmentNumber"
     OR NEW."scheduledDate" <> OLD."scheduledDate"
     OR NEW."tenantId" <> OLD."tenantId" THEN
    RAISE EXCEPTION 'practical test attempt % keeps its class, date and number', OLD."id";
  END IF;
  IF OLD."status" = 'CANCELLED' THEN
    RAISE EXCEPTION 'practical test attempt % was cancelled and is final', OLD."id";
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "practical_test_attempts_guard"
  BEFORE UPDATE OR DELETE ON "practical_test_attempts"
  FOR EACH ROW EXECUTE FUNCTION practical_test_attempt_guard();

ALTER TABLE "practical_test_attempt_events" ADD CONSTRAINT "practical_test_events_values_chk" CHECK (
  ("notes" IS NULL OR char_length("notes") BETWEEN 1 AND 1000)
  AND ("kind" NOT IN ('CANCELLED', 'RESCHEDULED', 'RESULT_CORRECTED', 'REVIEW_RAISED', 'REVIEW_RESOLVED', 'NOT_CONDUCTED')
       OR "notes" IS NOT NULL)
);

CREATE TRIGGER "practical_test_events_append_only"
  BEFORE UPDATE OR DELETE ON "practical_test_attempt_events"
  FOR EACH ROW EXECUTE FUNCTION application_finance_prevent_modification();

-- A re-examination fee follows exactly one failed practical test, once (the
-- CHECK ties the link to the fee reason, so the link alone is unique).
ALTER TABLE "application_package_price_revisions" ADD CONSTRAINT "package_price_revisions_practical_test_chk" CHECK (
  ("reasonCode"::text = 'PRACTICAL_TEST_REEXAMINATION_FEE') = ("practicalTestAttemptId" IS NOT NULL)
);
CREATE UNIQUE INDEX "package_price_revisions_practical_test_fee_key"
  ON "application_package_price_revisions"("practicalTestAttemptId")
  WHERE "practicalTestAttemptId" IS NOT NULL;
