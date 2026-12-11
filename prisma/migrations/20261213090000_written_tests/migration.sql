-- CreateEnum
CREATE TYPE "WrittenTestAttemptStatus" AS ENUM ('SCHEDULED', 'AWAITING_RESULT', 'COMPLETED', 'ABSENT', 'CANCELLED');

-- CreateEnum
CREATE TYPE "WrittenTestResult" AS ENUM ('PASSED', 'FAILED');

-- CreateEnum
CREATE TYPE "WrittenTestMethod" AS ENUM ('PAPER', 'COMPUTER', 'OTHER');

-- CreateEnum
CREATE TYPE "WrittenTestEventKind" AS ENUM ('SCHEDULED', 'RESCHEDULED', 'APPOINTMENT_CORRECTED', 'CANCELLED', 'ATTENDED', 'ABSENT', 'RESULT_RECORDED', 'RESULT_CORRECTED', 'HISTORICAL_RECORDED');

-- AlterEnum
ALTER TYPE "PackagePriceReason" ADD VALUE IF NOT EXISTS 'WRITTEN_TEST_REEXAMINATION_FEE';

-- AlterTable
ALTER TABLE "application_package_price_revisions" ADD COLUMN     "writtenTestAttemptId" UUID;

-- CreateTable
CREATE TABLE "written_test_attempts" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "applicationId" UUID NOT NULL,
    "applicationStageId" UUID NOT NULL,
    "appointmentNumber" INTEGER NOT NULL,
    "scheduledDate" DATE NOT NULL,
    "scheduledTime" TEXT,
    "location" TEXT,
    "language" "PreferredLanguage",
    "method" "WrittenTestMethod",
    "examReference" TEXT,
    "appointmentNotes" TEXT,
    "status" "WrittenTestAttemptStatus" NOT NULL,
    "actualExamDate" DATE,
    "attendanceRecordedAt" TIMESTAMP(3),
    "attendanceRecordedByTenantUserId" UUID,
    "absenceNotes" TEXT,
    "result" "WrittenTestResult",
    "score" INTEGER,
    "maximumScore" INTEGER,
    "resultReference" TEXT,
    "resultNotes" TEXT,
    "resultRecordedAt" TIMESTAMP(3),
    "resultRecordedByTenantUserId" UUID,
    "rescheduledFromAttemptId" UUID,
    "cancelledAt" TIMESTAMP(3),
    "cancelledByTenantUserId" UUID,
    "cancellationReason" TEXT,
    "historical" BOOLEAN NOT NULL DEFAULT false,
    "scheduledAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "scheduledByTenantUserId" UUID NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "clientRequestId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "written_test_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "written_test_attempt_events" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "applicationId" UUID NOT NULL,
    "attemptId" UUID NOT NULL,
    "kind" "WrittenTestEventKind" NOT NULL,
    "previous" JSONB,
    "next" JSONB,
    "notes" TEXT,
    "actorTenantUserId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "written_test_attempt_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "written_test_readiness_acknowledgements" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "applicationId" UUID NOT NULL,
    "attemptId" UUID NOT NULL,
    "warningCode" TEXT NOT NULL,
    "fingerprint" CHAR(64) NOT NULL,
    "details" JSONB NOT NULL,
    "actorTenantUserId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "written_test_readiness_acknowledgements_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "written_test_attempts_application_idx" ON "written_test_attempts"("tenantId", "applicationId", "status");

-- CreateIndex
CREATE INDEX "written_test_attempts_date_idx" ON "written_test_attempts"("tenantId", "scheduledDate");

-- CreateIndex
CREATE INDEX "written_test_attempts_stage_idx" ON "written_test_attempts"("tenantId", "applicationId", "applicationStageId");

-- CreateIndex
CREATE INDEX "written_test_attempts_attendance_by_idx" ON "written_test_attempts"("tenantId", "attendanceRecordedByTenantUserId");

-- CreateIndex
CREATE INDEX "written_test_attempts_result_by_idx" ON "written_test_attempts"("tenantId", "resultRecordedByTenantUserId");

-- CreateIndex
CREATE INDEX "written_test_attempts_cancelled_by_idx" ON "written_test_attempts"("tenantId", "cancelledByTenantUserId");

-- CreateIndex
CREATE INDEX "written_test_attempts_scheduled_by_idx" ON "written_test_attempts"("tenantId", "scheduledByTenantUserId");

-- CreateIndex
CREATE UNIQUE INDEX "written_test_attempts_tenantId_applicationId_id_key" ON "written_test_attempts"("tenantId", "applicationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "written_test_attempts_applicationId_appointmentNumber_key" ON "written_test_attempts"("applicationId", "appointmentNumber");

-- CreateIndex
CREATE UNIQUE INDEX "written_test_attempts_rescheduled_from_key" ON "written_test_attempts"("tenantId", "applicationId", "rescheduledFromAttemptId");

-- CreateIndex
CREATE UNIQUE INDEX "written_test_attempts_request_key" ON "written_test_attempts"("tenantId", "clientRequestId");

-- CreateIndex
CREATE INDEX "written_test_events_attempt_idx" ON "written_test_attempt_events"("tenantId", "applicationId", "attemptId", "createdAt");

-- CreateIndex
CREATE INDEX "written_test_events_actor_idx" ON "written_test_attempt_events"("tenantId", "actorTenantUserId");

-- CreateIndex
CREATE INDEX "written_test_acks_attempt_idx" ON "written_test_readiness_acknowledgements"("tenantId", "applicationId", "attemptId");

-- CreateIndex
CREATE INDEX "written_test_acks_actor_idx" ON "written_test_readiness_acknowledgements"("tenantId", "actorTenantUserId");

-- AddForeignKey
ALTER TABLE "application_package_price_revisions" ADD CONSTRAINT "package_price_revisions_written_test_fkey" FOREIGN KEY ("tenantId", "applicationId", "writtenTestAttemptId") REFERENCES "written_test_attempts"("tenantId", "applicationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "written_test_attempts" ADD CONSTRAINT "written_test_attempts_tenantId_applicationId_fkey" FOREIGN KEY ("tenantId", "applicationId") REFERENCES "licence_applications"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "written_test_attempts" ADD CONSTRAINT "written_test_attempts_stage_fkey" FOREIGN KEY ("tenantId", "applicationId", "applicationStageId") REFERENCES "application_stages"("tenantId", "applicationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "written_test_attempts" ADD CONSTRAINT "written_test_attempts_attendance_by_fkey" FOREIGN KEY ("tenantId", "attendanceRecordedByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "written_test_attempts" ADD CONSTRAINT "written_test_attempts_result_by_fkey" FOREIGN KEY ("tenantId", "resultRecordedByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "written_test_attempts" ADD CONSTRAINT "written_test_attempts_rescheduled_from_fkey" FOREIGN KEY ("tenantId", "applicationId", "rescheduledFromAttemptId") REFERENCES "written_test_attempts"("tenantId", "applicationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "written_test_attempts" ADD CONSTRAINT "written_test_attempts_cancelled_by_fkey" FOREIGN KEY ("tenantId", "cancelledByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "written_test_attempts" ADD CONSTRAINT "written_test_attempts_scheduled_by_fkey" FOREIGN KEY ("tenantId", "scheduledByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "written_test_attempt_events" ADD CONSTRAINT "written_test_attempt_events_tenantId_applicationId_fkey" FOREIGN KEY ("tenantId", "applicationId") REFERENCES "licence_applications"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "written_test_attempt_events" ADD CONSTRAINT "written_test_events_attempt_fkey" FOREIGN KEY ("tenantId", "applicationId", "attemptId") REFERENCES "written_test_attempts"("tenantId", "applicationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "written_test_attempt_events" ADD CONSTRAINT "written_test_events_actor_fkey" FOREIGN KEY ("tenantId", "actorTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "written_test_readiness_acknowledgements" ADD CONSTRAINT "written_test_readiness_acknowledgements_tenantId_applicati_fkey" FOREIGN KEY ("tenantId", "applicationId") REFERENCES "licence_applications"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "written_test_readiness_acknowledgements" ADD CONSTRAINT "written_test_acks_attempt_fkey" FOREIGN KEY ("tenantId", "applicationId", "attemptId") REFERENCES "written_test_attempts"("tenantId", "applicationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "written_test_readiness_acknowledgements" ADD CONSTRAINT "written_test_acks_actor_fkey" FOREIGN KEY ("tenantId", "actorTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- =============================================================================
-- Hand-written invariants (not expressible in the Prisma schema)
-- =============================================================================

-- At most one unresolved appointment per application.
CREATE UNIQUE INDEX "written_test_attempts_unresolved_key"
  ON "written_test_attempts"("applicationId")
  WHERE "status" IN ('SCHEDULED', 'AWAITING_RESULT');

ALTER TABLE "written_test_attempts" ADD CONSTRAINT "written_test_attempts_values_chk" CHECK (
  "appointmentNumber" >= 1
  AND "version" >= 1
  AND ("scheduledTime" IS NULL OR "scheduledTime" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
  -- A reported result only on a completed (attended) exam.
  AND (("status" = 'COMPLETED') = ("result" IS NOT NULL))
  AND (("result" IS NULL) = ("resultRecordedAt" IS NULL))
  AND (("resultRecordedAt" IS NULL) = ("resultRecordedByTenantUserId" IS NULL))
  -- Attended (awaiting or completed) ⇔ an actual exam date.
  AND (("status" IN ('AWAITING_RESULT', 'COMPLETED')) = ("actualExamDate" IS NOT NULL))
  AND (("status" IN ('AWAITING_RESULT', 'COMPLETED', 'ABSENT')) = ("attendanceRecordedAt" IS NOT NULL))
  AND (("attendanceRecordedAt" IS NULL) = ("attendanceRecordedByTenantUserId" IS NULL))
  AND ("status" = 'ABSENT' OR "absenceNotes" IS NULL)
  AND ("status" = 'COMPLETED' OR ("score" IS NULL AND "maximumScore" IS NULL
       AND "resultReference" IS NULL AND "resultNotes" IS NULL))
  AND ("score" IS NULL OR "score" >= 0)
  AND ("maximumScore" IS NULL OR "maximumScore" > 0)
  AND ("score" IS NULL OR "maximumScore" IS NULL OR "score" <= "maximumScore")
  AND (("status" = 'CANCELLED') = ("cancelledAt" IS NOT NULL))
  AND (("cancelledAt" IS NULL) = ("cancelledByTenantUserId" IS NULL))
  AND (("cancelledAt" IS NULL) = ("cancellationReason" IS NULL))
  AND ("rescheduledFromAttemptId" IS NULL OR "rescheduledFromAttemptId" <> "id")
  AND ("location" IS NULL OR char_length("location") BETWEEN 1 AND 200)
  AND ("examReference" IS NULL OR char_length("examReference") BETWEEN 1 AND 100)
  AND ("appointmentNotes" IS NULL OR char_length("appointmentNotes") BETWEEN 1 AND 500)
  AND ("absenceNotes" IS NULL OR char_length("absenceNotes") BETWEEN 1 AND 500)
  AND ("resultReference" IS NULL OR char_length("resultReference") BETWEEN 1 AND 100)
  AND ("resultNotes" IS NULL OR char_length("resultNotes") BETWEEN 1 AND 500)
  AND ("cancellationReason" IS NULL OR char_length("cancellationReason") BETWEEN 1 AND 500)
);

-- Never deleted; identity and ordering never change.
CREATE FUNCTION written_test_attempt_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'written_test_attempts rows cannot be deleted';
  END IF;
  IF NEW."applicationId" <> OLD."applicationId"
     OR NEW."applicationStageId" <> OLD."applicationStageId"
     OR NEW."appointmentNumber" <> OLD."appointmentNumber"
     OR NEW."tenantId" <> OLD."tenantId" THEN
    RAISE EXCEPTION 'written test attempt % keeps its application and number', OLD."id";
  END IF;
  IF OLD."status" = 'CANCELLED' THEN
    RAISE EXCEPTION 'written test attempt % was cancelled and is final', OLD."id";
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "written_test_attempts_guard"
  BEFORE UPDATE OR DELETE ON "written_test_attempts"
  FOR EACH ROW EXECUTE FUNCTION written_test_attempt_guard();

ALTER TABLE "written_test_attempt_events" ADD CONSTRAINT "written_test_events_values_chk" CHECK (
  ("notes" IS NULL OR char_length("notes") BETWEEN 1 AND 1000)
  AND ("kind" NOT IN ('CANCELLED', 'APPOINTMENT_CORRECTED', 'RESULT_CORRECTED', 'HISTORICAL_RECORDED', 'RESCHEDULED')
       OR "notes" IS NOT NULL)
);

ALTER TABLE "written_test_readiness_acknowledgements" ADD CONSTRAINT "written_test_acks_values_chk" CHECK (
  char_length("warningCode") BETWEEN 1 AND 60
);

CREATE TRIGGER "written_test_events_append_only"
  BEFORE UPDATE OR DELETE ON "written_test_attempt_events"
  FOR EACH ROW EXECUTE FUNCTION application_finance_prevent_modification();
CREATE TRIGGER "written_test_acks_append_only"
  BEFORE UPDATE OR DELETE ON "written_test_readiness_acknowledgements"
  FOR EACH ROW EXECUTE FUNCTION application_finance_prevent_modification();

-- A re-examination fee follows exactly one failed attempt, once (the CHECK
-- ties the link to the fee reason, so the link alone is unique).
ALTER TABLE "application_package_price_revisions" ADD CONSTRAINT "package_price_revisions_written_test_chk" CHECK (
  ("reasonCode"::text = 'WRITTEN_TEST_REEXAMINATION_FEE') = ("writtenTestAttemptId" IS NOT NULL)
);
CREATE UNIQUE INDEX "package_price_revisions_written_test_fee_key"
  ON "application_package_price_revisions"("writtenTestAttemptId")
  WHERE "writtenTestAttemptId" IS NOT NULL;
