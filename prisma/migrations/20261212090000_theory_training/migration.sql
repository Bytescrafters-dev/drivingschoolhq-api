-- CreateEnum
CREATE TYPE "TheorySessionStatus" AS ENUM ('SCHEDULED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "TheoryAttendanceStatus" AS ENUM ('PENDING', 'ATTENDED', 'ABSENT', 'CANCELLED');

-- CreateEnum
CREATE TYPE "TheoryTrainingOutcome" AS ENUM ('SUFFICIENT', 'MORE_TRAINING_REQUIRED');

-- CreateEnum
CREATE TYPE "TheoryAttendanceSource" AS ENUM ('QR', 'MANUAL');

-- CreateEnum
CREATE TYPE "TheoryParticipantEventKind" AS ENUM ('ENROLLED', 'WALKED_IN', 'CANCELLED', 'ATTENDED', 'ABSENT', 'OUTCOME_RECORDED', 'ATTENDANCE_CORRECTED', 'OUTCOME_CORRECTED');

-- CreateTable
CREATE TABLE "theory_training_sessions" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "branchId" UUID NOT NULL,
    "title" TEXT,
    "scheduledStartAt" TIMESTAMP(3) NOT NULL,
    "scheduledEndAt" TIMESTAMP(3) NOT NULL,
    "actualStartAt" TIMESTAMP(3),
    "actualEndAt" TIMESTAMP(3),
    "trainerTenantUserId" UUID,
    "capacity" INTEGER,
    "language" "PreferredLanguage",
    "location" TEXT,
    "notes" TEXT,
    "status" "TheorySessionStatus" NOT NULL DEFAULT 'SCHEDULED',
    "createdByTenantUserId" UUID NOT NULL,
    "startedByTenantUserId" UUID,
    "completedByTenantUserId" UUID,
    "cancelledAt" TIMESTAMP(3),
    "cancelledByTenantUserId" UUID,
    "cancellationReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "theory_training_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "theory_training_participants" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "sessionId" UUID NOT NULL,
    "applicationId" UUID NOT NULL,
    "applicationStageId" UUID NOT NULL,
    "cycle" INTEGER NOT NULL,
    "attendanceStatus" "TheoryAttendanceStatus" NOT NULL DEFAULT 'PENDING',
    "attendanceSource" "TheoryAttendanceSource",
    "attendedAt" TIMESTAMP(3),
    "attendanceRecordedAt" TIMESTAMP(3),
    "attendanceRecordedByTenantUserId" UUID,
    "absenceNotes" TEXT,
    "outcome" "TheoryTrainingOutcome",
    "feedback" TEXT,
    "outcomeRecordedAt" TIMESTAMP(3),
    "outcomeRecordedByTenantUserId" UUID,
    "walkIn" BOOLEAN NOT NULL DEFAULT false,
    "enrolledAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "enrolledByTenantUserId" UUID NOT NULL,
    "cancelledAt" TIMESTAMP(3),
    "cancelledByTenantUserId" UUID,
    "cancellationReason" TEXT,
    "rescheduledFromParticipantId" UUID,
    "clientRequestId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "theory_training_participants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "theory_training_participant_events" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "applicationId" UUID NOT NULL,
    "participantId" UUID NOT NULL,
    "kind" "TheoryParticipantEventKind" NOT NULL,
    "fromAttendance" "TheoryAttendanceStatus",
    "toAttendance" "TheoryAttendanceStatus",
    "outcome" "TheoryTrainingOutcome",
    "feedback" TEXT,
    "notes" TEXT,
    "actorTenantUserId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "theory_training_participant_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "theory_training_reopenings" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "applicationId" UUID NOT NULL,
    "applicationStageId" UUID NOT NULL,
    "cycle" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "actorTenantUserId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "theory_training_reopenings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "theory_sessions_branch_schedule_idx" ON "theory_training_sessions"("tenantId", "branchId", "status", "scheduledStartAt");

-- CreateIndex
CREATE INDEX "theory_sessions_trainer_idx" ON "theory_training_sessions"("tenantId", "trainerTenantUserId", "scheduledStartAt");

-- CreateIndex
CREATE INDEX "theory_training_sessions_tenantId_createdByTenantUserId_idx" ON "theory_training_sessions"("tenantId", "createdByTenantUserId");

-- CreateIndex
CREATE INDEX "theory_training_sessions_tenantId_startedByTenantUserId_idx" ON "theory_training_sessions"("tenantId", "startedByTenantUserId");

-- CreateIndex
CREATE INDEX "theory_training_sessions_tenantId_completedByTenantUserId_idx" ON "theory_training_sessions"("tenantId", "completedByTenantUserId");

-- CreateIndex
CREATE INDEX "theory_training_sessions_tenantId_cancelledByTenantUserId_idx" ON "theory_training_sessions"("tenantId", "cancelledByTenantUserId");

-- CreateIndex
CREATE UNIQUE INDEX "theory_training_sessions_tenantId_id_key" ON "theory_training_sessions"("tenantId", "id");

-- CreateIndex
CREATE INDEX "theory_participants_application_idx" ON "theory_training_participants"("tenantId", "applicationId", "createdAt");

-- CreateIndex
CREATE INDEX "theory_participants_session_idx" ON "theory_training_participants"("tenantId", "sessionId", "attendanceStatus");

-- CreateIndex
CREATE INDEX "theory_participants_stage_idx" ON "theory_training_participants"("tenantId", "applicationId", "applicationStageId");

-- CreateIndex
CREATE INDEX "theory_participants_attendance_by_idx" ON "theory_training_participants"("tenantId", "attendanceRecordedByTenantUserId");

-- CreateIndex
CREATE INDEX "theory_participants_outcome_by_idx" ON "theory_training_participants"("tenantId", "outcomeRecordedByTenantUserId");

-- CreateIndex
CREATE INDEX "theory_participants_enrolled_by_idx" ON "theory_training_participants"("tenantId", "enrolledByTenantUserId");

-- CreateIndex
CREATE INDEX "theory_participants_cancelled_by_idx" ON "theory_training_participants"("tenantId", "cancelledByTenantUserId");

-- CreateIndex
CREATE UNIQUE INDEX "theory_training_participants_tenantId_id_key" ON "theory_training_participants"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "theory_participants_rescheduled_from_key" ON "theory_training_participants"("tenantId", "rescheduledFromParticipantId");

-- CreateIndex
CREATE UNIQUE INDEX "theory_participants_request_key" ON "theory_training_participants"("tenantId", "clientRequestId");

-- CreateIndex
CREATE INDEX "theory_participant_events_participant_idx" ON "theory_training_participant_events"("tenantId", "participantId", "createdAt");

-- CreateIndex
CREATE INDEX "theory_participant_events_application_idx" ON "theory_training_participant_events"("tenantId", "applicationId");

-- CreateIndex
CREATE INDEX "theory_participant_events_actor_idx" ON "theory_training_participant_events"("tenantId", "actorTenantUserId");

-- CreateIndex
CREATE INDEX "theory_reopenings_stage_idx" ON "theory_training_reopenings"("tenantId", "applicationId", "applicationStageId");

-- CreateIndex
CREATE INDEX "theory_reopenings_actor_idx" ON "theory_training_reopenings"("tenantId", "actorTenantUserId");

-- CreateIndex
CREATE UNIQUE INDEX "theory_training_reopenings_applicationId_cycle_key" ON "theory_training_reopenings"("applicationId", "cycle");

-- AddForeignKey
ALTER TABLE "theory_training_sessions" ADD CONSTRAINT "theory_training_sessions_tenantId_branchId_fkey" FOREIGN KEY ("tenantId", "branchId") REFERENCES "branches"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "theory_training_sessions" ADD CONSTRAINT "theory_training_sessions_tenantId_trainerTenantUserId_fkey" FOREIGN KEY ("tenantId", "trainerTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "theory_training_sessions" ADD CONSTRAINT "theory_training_sessions_tenantId_createdByTenantUserId_fkey" FOREIGN KEY ("tenantId", "createdByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "theory_training_sessions" ADD CONSTRAINT "theory_training_sessions_tenantId_startedByTenantUserId_fkey" FOREIGN KEY ("tenantId", "startedByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "theory_training_sessions" ADD CONSTRAINT "theory_training_sessions_tenantId_completedByTenantUserId_fkey" FOREIGN KEY ("tenantId", "completedByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "theory_training_sessions" ADD CONSTRAINT "theory_training_sessions_tenantId_cancelledByTenantUserId_fkey" FOREIGN KEY ("tenantId", "cancelledByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "theory_training_participants" ADD CONSTRAINT "theory_training_participants_tenantId_sessionId_fkey" FOREIGN KEY ("tenantId", "sessionId") REFERENCES "theory_training_sessions"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "theory_training_participants" ADD CONSTRAINT "theory_training_participants_tenantId_applicationId_fkey" FOREIGN KEY ("tenantId", "applicationId") REFERENCES "licence_applications"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "theory_training_participants" ADD CONSTRAINT "theory_participants_stage_fkey" FOREIGN KEY ("tenantId", "applicationId", "applicationStageId") REFERENCES "application_stages"("tenantId", "applicationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "theory_training_participants" ADD CONSTRAINT "theory_participants_attendance_by_fkey" FOREIGN KEY ("tenantId", "attendanceRecordedByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "theory_training_participants" ADD CONSTRAINT "theory_participants_outcome_by_fkey" FOREIGN KEY ("tenantId", "outcomeRecordedByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "theory_training_participants" ADD CONSTRAINT "theory_participants_enrolled_by_fkey" FOREIGN KEY ("tenantId", "enrolledByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "theory_training_participants" ADD CONSTRAINT "theory_participants_cancelled_by_fkey" FOREIGN KEY ("tenantId", "cancelledByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "theory_training_participants" ADD CONSTRAINT "theory_participants_rescheduled_from_fkey" FOREIGN KEY ("tenantId", "rescheduledFromParticipantId") REFERENCES "theory_training_participants"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "theory_training_participant_events" ADD CONSTRAINT "theory_training_participant_events_tenantId_applicationId_fkey" FOREIGN KEY ("tenantId", "applicationId") REFERENCES "licence_applications"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "theory_training_participant_events" ADD CONSTRAINT "theory_participant_events_participant_fkey" FOREIGN KEY ("tenantId", "participantId") REFERENCES "theory_training_participants"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "theory_training_participant_events" ADD CONSTRAINT "theory_participant_events_actor_fkey" FOREIGN KEY ("tenantId", "actorTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "theory_training_reopenings" ADD CONSTRAINT "theory_training_reopenings_tenantId_applicationId_fkey" FOREIGN KEY ("tenantId", "applicationId") REFERENCES "licence_applications"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "theory_training_reopenings" ADD CONSTRAINT "theory_reopenings_stage_fkey" FOREIGN KEY ("tenantId", "applicationId", "applicationStageId") REFERENCES "application_stages"("tenantId", "applicationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "theory_training_reopenings" ADD CONSTRAINT "theory_reopenings_actor_fkey" FOREIGN KEY ("tenantId", "actorTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- =============================================================================
-- Hand-written invariants (not expressible in the Prisma schema)
-- =============================================================================

ALTER TABLE "theory_training_sessions" ADD CONSTRAINT "theory_sessions_values_chk" CHECK (
  "scheduledStartAt" < "scheduledEndAt"
  AND ("capacity" IS NULL OR "capacity" BETWEEN 1 AND 1000)
  AND ("title" IS NULL OR char_length("title") BETWEEN 1 AND 200)
  AND ("location" IS NULL OR char_length("location") BETWEEN 1 AND 200)
  AND ("notes" IS NULL OR char_length("notes") BETWEEN 1 AND 1000)
  AND ("cancellationReason" IS NULL OR char_length("cancellationReason") BETWEEN 1 AND 500)
  -- Started and completed only by the assigned trainer, at recorded times.
  AND (("status" IN ('IN_PROGRESS', 'COMPLETED')) = ("actualStartAt" IS NOT NULL))
  AND (("actualStartAt" IS NULL) = ("startedByTenantUserId" IS NULL))
  AND ("startedByTenantUserId" IS NULL OR "startedByTenantUserId" = "trainerTenantUserId")
  AND (("status" = 'COMPLETED') = ("actualEndAt" IS NOT NULL))
  AND (("actualEndAt" IS NULL) = ("completedByTenantUserId" IS NULL))
  AND ("completedByTenantUserId" IS NULL OR "completedByTenantUserId" = "trainerTenantUserId")
  AND ("actualEndAt" IS NULL OR "actualEndAt" >= "actualStartAt")
  AND (("status" = 'CANCELLED') = ("cancelledAt" IS NOT NULL))
  AND (("cancelledAt" IS NULL) = ("cancelledByTenantUserId" IS NULL))
  AND (("cancelledAt" IS NULL) = ("cancellationReason" IS NULL))
);

-- Never deleted; only SCHEDULED → IN_PROGRESS → COMPLETED or
-- SCHEDULED → CANCELLED; once started the trainer, schedule and details are
-- frozen; completed and cancelled sessions are final.
CREATE FUNCTION theory_session_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'theory_training_sessions rows cannot be deleted';
  END IF;
  IF OLD."status" IN ('COMPLETED', 'CANCELLED') THEN
    RAISE EXCEPTION 'theory session % is final', OLD."id";
  END IF;
  IF OLD."status" = 'SCHEDULED' AND NEW."status" = 'IN_PROGRESS'
     AND NEW."trainerTenantUserId" IS DISTINCT FROM OLD."trainerTenantUserId" THEN
    RAISE EXCEPTION 'theory session % starts with its assigned trainer', OLD."id";
  END IF;
  IF NEW."status" <> OLD."status" AND NOT (
    (OLD."status" = 'SCHEDULED' AND NEW."status" IN ('IN_PROGRESS', 'CANCELLED'))
    OR (OLD."status" = 'IN_PROGRESS' AND NEW."status" = 'COMPLETED')
  ) THEN
    RAISE EXCEPTION 'theory session % cannot go from % to %', OLD."id", OLD."status", NEW."status";
  END IF;
  IF OLD."status" = 'IN_PROGRESS' AND (
    NEW."trainerTenantUserId" IS DISTINCT FROM OLD."trainerTenantUserId"
    OR NEW."scheduledStartAt" <> OLD."scheduledStartAt"
    OR NEW."scheduledEndAt" <> OLD."scheduledEndAt"
    OR NEW."capacity" IS DISTINCT FROM OLD."capacity"
    OR NEW."title" IS DISTINCT FROM OLD."title"
    OR NEW."location" IS DISTINCT FROM OLD."location"
    OR NEW."language" IS DISTINCT FROM OLD."language"
    OR NEW."branchId" <> OLD."branchId"
    OR NEW."actualStartAt" IS DISTINCT FROM OLD."actualStartAt"
    OR NEW."startedByTenantUserId" IS DISTINCT FROM OLD."startedByTenantUserId"
  ) THEN
    RAISE EXCEPTION 'theory session % has started: its trainer and details are frozen', OLD."id";
  END IF;
  IF NEW."branchId" <> OLD."branchId" THEN
    RAISE EXCEPTION 'theory sessions do not move between branches';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "theory_sessions_guard"
  BEFORE UPDATE OR DELETE ON "theory_training_sessions"
  FOR EACH ROW EXECUTE FUNCTION theory_session_guard();

-- One live booking per application and session (cancelled rows are kept).
CREATE UNIQUE INDEX "theory_participants_live_key"
  ON "theory_training_participants"("sessionId", "applicationId")
  WHERE "attendanceStatus" <> 'CANCELLED';

ALTER TABLE "theory_training_participants" ADD CONSTRAINT "theory_participants_values_chk" CHECK (
  "cycle" >= 1
  AND (("attendanceStatus" = 'ATTENDED') = ("attendedAt" IS NOT NULL))
  AND (("attendanceStatus" = 'ATTENDED') = ("attendanceSource" IS NOT NULL))
  AND (("attendanceStatus" IN ('ATTENDED', 'ABSENT')) = ("attendanceRecordedAt" IS NOT NULL))
  AND (("attendanceRecordedAt" IS NULL) = ("attendanceRecordedByTenantUserId" IS NULL))
  AND ("attendanceStatus" = 'ABSENT' OR "absenceNotes" IS NULL)
  AND ("absenceNotes" IS NULL OR char_length("absenceNotes") BETWEEN 1 AND 500)
  -- An outcome needs attendance and a feedback note.
  AND ("outcome" IS NULL OR "attendanceStatus" = 'ATTENDED')
  AND (("outcome" IS NULL) = ("feedback" IS NULL))
  AND ("feedback" IS NULL OR char_length(btrim("feedback")) BETWEEN 1 AND 1000)
  AND (("outcome" IS NULL) = ("outcomeRecordedAt" IS NULL))
  AND (("outcomeRecordedAt" IS NULL) = ("outcomeRecordedByTenantUserId" IS NULL))
  AND (("attendanceStatus" = 'CANCELLED') = ("cancelledAt" IS NOT NULL))
  AND (("cancelledAt" IS NULL) = ("cancelledByTenantUserId" IS NULL))
  AND (("cancelledAt" IS NULL) = ("cancellationReason" IS NULL))
  AND ("cancellationReason" IS NULL OR char_length("cancellationReason") BETWEEN 1 AND 500)
  AND ("rescheduledFromParticipantId" IS NULL OR "rescheduledFromParticipantId" <> "id")
);

-- Bookings are never deleted; a cancelled booking is final.
CREATE FUNCTION theory_participant_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'theory_training_participants rows cannot be deleted';
  END IF;
  IF OLD."attendanceStatus" = 'CANCELLED' THEN
    RAISE EXCEPTION 'theory booking % was cancelled and is final', OLD."id";
  END IF;
  IF NEW."sessionId" <> OLD."sessionId" OR NEW."applicationId" <> OLD."applicationId" THEN
    RAISE EXCEPTION 'theory booking % keeps its session and application', OLD."id";
  END IF;
  -- Only an outstanding booking moves forward to a reopened cycle.
  IF NEW."cycle" <> OLD."cycle" AND NOT (
    OLD."attendanceStatus" = 'PENDING' AND NEW."attendanceStatus" = 'PENDING'
    AND NEW."cycle" > OLD."cycle"
  ) THEN
    RAISE EXCEPTION 'theory booking % keeps its cycle', OLD."id";
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "theory_participants_guard"
  BEFORE UPDATE OR DELETE ON "theory_training_participants"
  FOR EACH ROW EXECUTE FUNCTION theory_participant_guard();

ALTER TABLE "theory_training_participant_events" ADD CONSTRAINT "theory_participant_events_values_chk" CHECK (
  ("notes" IS NULL OR char_length("notes") BETWEEN 1 AND 1000)
  AND ("feedback" IS NULL OR char_length("feedback") BETWEEN 1 AND 1000)
  AND ("kind" NOT IN ('OUTCOME_RECORDED', 'OUTCOME_CORRECTED') OR ("outcome" IS NOT NULL AND "feedback" IS NOT NULL))
  AND ("kind" NOT IN ('CANCELLED', 'ATTENDANCE_CORRECTED', 'OUTCOME_CORRECTED') OR "notes" IS NOT NULL)
);

ALTER TABLE "theory_training_reopenings" ADD CONSTRAINT "theory_reopenings_values_chk" CHECK (
  "cycle" >= 2 AND char_length("reason") BETWEEN 1 AND 500
);

CREATE TRIGGER "theory_participant_events_append_only"
  BEFORE UPDATE OR DELETE ON "theory_training_participant_events"
  FOR EACH ROW EXECUTE FUNCTION application_finance_prevent_modification();
CREATE TRIGGER "theory_reopenings_append_only"
  BEFORE UPDATE OR DELETE ON "theory_training_reopenings"
  FOR EACH ROW EXECUTE FUNCTION application_finance_prevent_modification();
