-- CreateEnum
CREATE TYPE "PracticalSessionStatus" AS ENUM ('SCHEDULED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "PracticalAssignmentStatus" AS ENUM ('PENDING_ACCEPTANCE', 'ACCEPTED', 'DECLINED', 'WITHDRAWN');

-- CreateEnum
CREATE TYPE "PracticalAttendanceStatus" AS ENUM ('PENDING', 'ATTENDED', 'ABSENT', 'CANCELLED');

-- CreateEnum
CREATE TYPE "PracticalAttendanceSource" AS ENUM ('QR', 'MANUAL');

-- CreateEnum
CREATE TYPE "PracticalEnrolmentSource" AS ENUM ('STAFF', 'INSTRUCTOR');

-- CreateEnum
CREATE TYPE "PracticalTrainingOutcome" AS ENUM ('SUFFICIENT', 'MORE_TRAINING_REQUIRED');

-- CreateEnum
CREATE TYPE "PracticalDrivingAuthorization" AS ENUM ('LEARNER_PERMIT', 'EXISTING_LICENCE_CONFIRMED');

-- CreateEnum
CREATE TYPE "PracticalParticipantEventKind" AS ENUM ('ENROLLED', 'WALKED_IN', 'CANCELLED', 'ATTENDED', 'ABSENT', 'NO_DRIVING_RECORDED', 'TURN_STARTED', 'TURN_ENDED', 'TURN_CORRECTED', 'OUTCOME_RECORDED', 'ATTENDANCE_CORRECTED', 'OUTCOME_CORRECTED');

-- CreateTable
CREATE TABLE "practical_training_sessions" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "branchId" UUID NOT NULL,
    "vehicleClassId" UUID NOT NULL,
    "scheduledStartAt" TIMESTAMP(3) NOT NULL,
    "scheduledEndAt" TIMESTAMP(3) NOT NULL,
    "actualStartAt" TIMESTAMP(3),
    "actualEndAt" TIMESTAMP(3),
    "vehicleId" UUID,
    "vehicleAccessId" UUID,
    "capacity" INTEGER,
    "location" TEXT,
    "notes" TEXT,
    "status" "PracticalSessionStatus" NOT NULL DEFAULT 'SCHEDULED',
    "revision" INTEGER NOT NULL DEFAULT 1,
    "startOdometerReadingId" UUID,
    "startOdometerException" TEXT,
    "endOdometerReadingId" UUID,
    "endOdometerException" TEXT,
    "completionNotes" TEXT,
    "createdByTenantUserId" UUID NOT NULL,
    "startedByTenantUserId" UUID,
    "completedByTenantUserId" UUID,
    "cancelledAt" TIMESTAMP(3),
    "cancelledByTenantUserId" UUID,
    "cancellationReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "practical_training_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "practical_instructor_assignments" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "sessionId" UUID NOT NULL,
    "instructorProfileId" UUID NOT NULL,
    "sessionRevision" INTEGER NOT NULL,
    "status" "PracticalAssignmentStatus" NOT NULL DEFAULT 'PENDING_ACCEPTANCE',
    "assignedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "assignedByTenantUserId" UUID NOT NULL,
    "note" TEXT,
    "acceptedAt" TIMESTAMP(3),
    "respondedAt" TIMESTAMP(3),
    "respondedByTenantUserId" UUID,
    "responseReason" TEXT,
    "supersededAt" TIMESTAMP(3),
    "supersededReason" TEXT,

    CONSTRAINT "practical_instructor_assignments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "practical_training_participants" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "sessionId" UUID NOT NULL,
    "applicationId" UUID NOT NULL,
    "applicationVehicleClassId" UUID NOT NULL,
    "applicationStageId" UUID NOT NULL,
    "cycle" INTEGER NOT NULL,
    "attendanceStatus" "PracticalAttendanceStatus" NOT NULL DEFAULT 'PENDING',
    "attendanceSource" "PracticalAttendanceSource",
    "attendedAt" TIMESTAMP(3),
    "attendanceRecordedAt" TIMESTAMP(3),
    "attendanceRecordedByTenantUserId" UUID,
    "absenceNotes" TEXT,
    "noDrivingReason" TEXT,
    "outcome" "PracticalTrainingOutcome",
    "feedback" TEXT,
    "outcomeRecordedAt" TIMESTAMP(3),
    "outcomeRecordedByTenantUserId" UUID,
    "enrolmentSource" "PracticalEnrolmentSource" NOT NULL,
    "walkIn" BOOLEAN NOT NULL DEFAULT false,
    "conditional" BOOLEAN NOT NULL DEFAULT false,
    "enrolledAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "enrolledByTenantUserId" UUID NOT NULL,
    "cancelledAt" TIMESTAMP(3),
    "cancelledByTenantUserId" UUID,
    "cancellationReason" TEXT,
    "rescheduledFromParticipantId" UUID,
    "clientRequestId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "practical_training_participants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "practical_training_activities" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "sessionId" UUID NOT NULL,
    "applicationId" UUID NOT NULL,
    "participantId" UUID NOT NULL,
    "customerId" UUID NOT NULL,
    "instructorProfileId" UUID NOT NULL,
    "vehicleId" UUID NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "endedAt" TIMESTAMP(3),
    "durationSeconds" INTEGER,
    "startedByTenantUserId" UUID NOT NULL,
    "endedByTenantUserId" UUID,
    "authorization" "PracticalDrivingAuthorization" NOT NULL,
    "existingLicenceNote" TEXT,
    "permitEntitlementId" UUID,
    "notes" TEXT,
    "clientRequestId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "practical_training_activities_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "practical_training_participant_events" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "applicationId" UUID NOT NULL,
    "participantId" UUID NOT NULL,
    "activityId" UUID,
    "kind" "PracticalParticipantEventKind" NOT NULL,
    "fromAttendance" "PracticalAttendanceStatus",
    "toAttendance" "PracticalAttendanceStatus",
    "outcome" "PracticalTrainingOutcome",
    "feedback" TEXT,
    "notes" TEXT,
    "previousStartedAt" TIMESTAMP(3),
    "previousEndedAt" TIMESTAMP(3),
    "actorTenantUserId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "practical_training_participant_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "practical_training_reopenings" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "applicationId" UUID NOT NULL,
    "applicationVehicleClassId" UUID NOT NULL,
    "cycle" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "actorTenantUserId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "practical_training_reopenings_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "practical_sessions_branch_schedule_idx" ON "practical_training_sessions"("tenantId", "branchId", "status", "scheduledStartAt");

-- CreateIndex
CREATE INDEX "practical_sessions_vehicle_idx" ON "practical_training_sessions"("tenantId", "vehicleId", "status", "scheduledStartAt");

-- CreateIndex
CREATE INDEX "practical_sessions_vehicle_access_idx" ON "practical_training_sessions"("tenantId", "vehicleAccessId");

-- CreateIndex
CREATE INDEX "practical_sessions_class_idx" ON "practical_training_sessions"("vehicleClassId");

-- CreateIndex
CREATE INDEX "practical_sessions_created_by_idx" ON "practical_training_sessions"("tenantId", "createdByTenantUserId");

-- CreateIndex
CREATE INDEX "practical_sessions_started_by_idx" ON "practical_training_sessions"("tenantId", "startedByTenantUserId");

-- CreateIndex
CREATE INDEX "practical_sessions_completed_by_idx" ON "practical_training_sessions"("tenantId", "completedByTenantUserId");

-- CreateIndex
CREATE INDEX "practical_sessions_cancelled_by_idx" ON "practical_training_sessions"("tenantId", "cancelledByTenantUserId");

-- CreateIndex
CREATE UNIQUE INDEX "practical_training_sessions_tenantId_id_key" ON "practical_training_sessions"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "practical_sessions_start_reading_key" ON "practical_training_sessions"("tenantId", "startOdometerReadingId");

-- CreateIndex
CREATE UNIQUE INDEX "practical_sessions_end_reading_key" ON "practical_training_sessions"("tenantId", "endOdometerReadingId");

-- CreateIndex
CREATE INDEX "practical_assignments_session_idx" ON "practical_instructor_assignments"("tenantId", "sessionId", "assignedAt");

-- CreateIndex
CREATE INDEX "practical_assignments_instructor_idx" ON "practical_instructor_assignments"("tenantId", "instructorProfileId", "supersededAt");

-- CreateIndex
CREATE INDEX "practical_assignments_assigned_by_idx" ON "practical_instructor_assignments"("tenantId", "assignedByTenantUserId");

-- CreateIndex
CREATE INDEX "practical_assignments_responded_by_idx" ON "practical_instructor_assignments"("tenantId", "respondedByTenantUserId");

-- CreateIndex
CREATE INDEX "practical_participants_class_idx" ON "practical_training_participants"("tenantId", "applicationId", "applicationVehicleClassId", "enrolledAt");

-- CreateIndex
CREATE INDEX "practical_participants_session_idx" ON "practical_training_participants"("tenantId", "sessionId", "attendanceStatus");

-- CreateIndex
CREATE INDEX "practical_participants_stage_idx" ON "practical_training_participants"("tenantId", "applicationId", "applicationStageId");

-- CreateIndex
CREATE INDEX "practical_participants_attendance_by_idx" ON "practical_training_participants"("tenantId", "attendanceRecordedByTenantUserId");

-- CreateIndex
CREATE INDEX "practical_participants_outcome_by_idx" ON "practical_training_participants"("tenantId", "outcomeRecordedByTenantUserId");

-- CreateIndex
CREATE INDEX "practical_participants_enrolled_by_idx" ON "practical_training_participants"("tenantId", "enrolledByTenantUserId");

-- CreateIndex
CREATE INDEX "practical_participants_cancelled_by_idx" ON "practical_training_participants"("tenantId", "cancelledByTenantUserId");

-- CreateIndex
CREATE UNIQUE INDEX "practical_training_participants_tenantId_id_key" ON "practical_training_participants"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "practical_participants_parents_key" ON "practical_training_participants"("tenantId", "sessionId", "applicationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "practical_participants_rescheduled_from_key" ON "practical_training_participants"("tenantId", "rescheduledFromParticipantId");

-- CreateIndex
CREATE UNIQUE INDEX "practical_participants_request_key" ON "practical_training_participants"("tenantId", "clientRequestId");

-- CreateIndex
CREATE INDEX "practical_activities_session_idx" ON "practical_training_activities"("tenantId", "sessionId");

-- CreateIndex
CREATE INDEX "practical_activities_participant_idx" ON "practical_training_activities"("tenantId", "participantId", "startedAt");

-- CreateIndex
CREATE INDEX "practical_activities_customer_idx" ON "practical_training_activities"("tenantId", "customerId", "startedAt");

-- CreateIndex
CREATE INDEX "practical_activities_instructor_idx" ON "practical_training_activities"("tenantId", "instructorProfileId", "startedAt");

-- CreateIndex
CREATE INDEX "practical_activities_vehicle_idx" ON "practical_training_activities"("tenantId", "vehicleId", "startedAt");

-- CreateIndex
CREATE INDEX "practical_activities_started_by_idx" ON "practical_training_activities"("tenantId", "startedByTenantUserId");

-- CreateIndex
CREATE INDEX "practical_activities_ended_by_idx" ON "practical_training_activities"("tenantId", "endedByTenantUserId");

-- CreateIndex
CREATE INDEX "practical_activities_entitlement_idx" ON "practical_training_activities"("tenantId", "applicationId", "permitEntitlementId");

-- CreateIndex
CREATE UNIQUE INDEX "practical_activities_request_key" ON "practical_training_activities"("tenantId", "clientRequestId");

-- CreateIndex
CREATE INDEX "practical_events_participant_idx" ON "practical_training_participant_events"("tenantId", "participantId", "createdAt");

-- CreateIndex
CREATE INDEX "practical_events_application_idx" ON "practical_training_participant_events"("tenantId", "applicationId");

-- CreateIndex
CREATE INDEX "practical_events_actor_idx" ON "practical_training_participant_events"("tenantId", "actorTenantUserId");

-- CreateIndex
CREATE INDEX "practical_reopenings_class_idx" ON "practical_training_reopenings"("tenantId", "applicationId", "applicationVehicleClassId");

-- CreateIndex
CREATE INDEX "practical_reopenings_actor_idx" ON "practical_training_reopenings"("tenantId", "actorTenantUserId");

-- CreateIndex
CREATE UNIQUE INDEX "practical_reopenings_cycle_key" ON "practical_training_reopenings"("applicationVehicleClassId", "cycle");

-- CreateIndex
CREATE UNIQUE INDEX "vehicle_odometer_readings_tenantId_id_key" ON "vehicle_odometer_readings"("tenantId", "id");

-- AddForeignKey
ALTER TABLE "practical_training_sessions" ADD CONSTRAINT "practical_training_sessions_tenantId_branchId_fkey" FOREIGN KEY ("tenantId", "branchId") REFERENCES "branches"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practical_training_sessions" ADD CONSTRAINT "practical_training_sessions_vehicleClassId_fkey" FOREIGN KEY ("vehicleClassId") REFERENCES "vehicle_classes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practical_training_sessions" ADD CONSTRAINT "practical_training_sessions_tenantId_vehicleId_fkey" FOREIGN KEY ("tenantId", "vehicleId") REFERENCES "vehicles"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practical_training_sessions" ADD CONSTRAINT "practical_training_sessions_tenantId_vehicleAccessId_fkey" FOREIGN KEY ("tenantId", "vehicleAccessId") REFERENCES "branch_vehicle_accesses"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practical_training_sessions" ADD CONSTRAINT "practical_sessions_start_reading_fkey" FOREIGN KEY ("tenantId", "startOdometerReadingId") REFERENCES "vehicle_odometer_readings"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practical_training_sessions" ADD CONSTRAINT "practical_sessions_end_reading_fkey" FOREIGN KEY ("tenantId", "endOdometerReadingId") REFERENCES "vehicle_odometer_readings"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practical_training_sessions" ADD CONSTRAINT "practical_sessions_created_by_fkey" FOREIGN KEY ("tenantId", "createdByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practical_training_sessions" ADD CONSTRAINT "practical_sessions_started_by_fkey" FOREIGN KEY ("tenantId", "startedByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practical_training_sessions" ADD CONSTRAINT "practical_sessions_completed_by_fkey" FOREIGN KEY ("tenantId", "completedByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practical_training_sessions" ADD CONSTRAINT "practical_sessions_cancelled_by_fkey" FOREIGN KEY ("tenantId", "cancelledByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practical_instructor_assignments" ADD CONSTRAINT "practical_assignments_session_fkey" FOREIGN KEY ("tenantId", "sessionId") REFERENCES "practical_training_sessions"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practical_instructor_assignments" ADD CONSTRAINT "practical_assignments_instructor_fkey" FOREIGN KEY ("tenantId", "instructorProfileId") REFERENCES "instructor_profiles"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practical_instructor_assignments" ADD CONSTRAINT "practical_assignments_assigned_by_fkey" FOREIGN KEY ("tenantId", "assignedByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practical_instructor_assignments" ADD CONSTRAINT "practical_assignments_responded_by_fkey" FOREIGN KEY ("tenantId", "respondedByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practical_training_participants" ADD CONSTRAINT "practical_participants_session_fkey" FOREIGN KEY ("tenantId", "sessionId") REFERENCES "practical_training_sessions"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practical_training_participants" ADD CONSTRAINT "practical_participants_application_fkey" FOREIGN KEY ("tenantId", "applicationId") REFERENCES "licence_applications"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practical_training_participants" ADD CONSTRAINT "practical_participants_class_fkey" FOREIGN KEY ("tenantId", "applicationId", "applicationVehicleClassId") REFERENCES "application_vehicle_classes"("tenantId", "applicationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practical_training_participants" ADD CONSTRAINT "practical_participants_stage_fkey" FOREIGN KEY ("tenantId", "applicationId", "applicationStageId") REFERENCES "application_stages"("tenantId", "applicationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practical_training_participants" ADD CONSTRAINT "practical_participants_attendance_by_fkey" FOREIGN KEY ("tenantId", "attendanceRecordedByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practical_training_participants" ADD CONSTRAINT "practical_participants_outcome_by_fkey" FOREIGN KEY ("tenantId", "outcomeRecordedByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practical_training_participants" ADD CONSTRAINT "practical_participants_enrolled_by_fkey" FOREIGN KEY ("tenantId", "enrolledByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practical_training_participants" ADD CONSTRAINT "practical_participants_cancelled_by_fkey" FOREIGN KEY ("tenantId", "cancelledByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practical_training_participants" ADD CONSTRAINT "practical_participants_rescheduled_from_fkey" FOREIGN KEY ("tenantId", "rescheduledFromParticipantId") REFERENCES "practical_training_participants"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practical_training_activities" ADD CONSTRAINT "practical_activities_session_fkey" FOREIGN KEY ("tenantId", "sessionId") REFERENCES "practical_training_sessions"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practical_training_activities" ADD CONSTRAINT "practical_activities_participant_fkey" FOREIGN KEY ("tenantId", "sessionId", "applicationId", "participantId") REFERENCES "practical_training_participants"("tenantId", "sessionId", "applicationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practical_training_activities" ADD CONSTRAINT "practical_activities_customer_fkey" FOREIGN KEY ("tenantId", "customerId") REFERENCES "customers"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practical_training_activities" ADD CONSTRAINT "practical_activities_instructor_fkey" FOREIGN KEY ("tenantId", "instructorProfileId") REFERENCES "instructor_profiles"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practical_training_activities" ADD CONSTRAINT "practical_activities_vehicle_fkey" FOREIGN KEY ("tenantId", "vehicleId") REFERENCES "vehicles"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practical_training_activities" ADD CONSTRAINT "practical_activities_started_by_fkey" FOREIGN KEY ("tenantId", "startedByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practical_training_activities" ADD CONSTRAINT "practical_activities_ended_by_fkey" FOREIGN KEY ("tenantId", "endedByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practical_training_activities" ADD CONSTRAINT "practical_activities_entitlement_fkey" FOREIGN KEY ("tenantId", "applicationId", "permitEntitlementId") REFERENCES "learner_permit_entitlements"("tenantId", "applicationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practical_training_participant_events" ADD CONSTRAINT "practical_events_application_fkey" FOREIGN KEY ("tenantId", "applicationId") REFERENCES "licence_applications"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practical_training_participant_events" ADD CONSTRAINT "practical_events_participant_fkey" FOREIGN KEY ("tenantId", "participantId") REFERENCES "practical_training_participants"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practical_training_participant_events" ADD CONSTRAINT "practical_events_actor_fkey" FOREIGN KEY ("tenantId", "actorTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practical_training_reopenings" ADD CONSTRAINT "practical_reopenings_application_fkey" FOREIGN KEY ("tenantId", "applicationId") REFERENCES "licence_applications"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practical_training_reopenings" ADD CONSTRAINT "practical_reopenings_class_fkey" FOREIGN KEY ("tenantId", "applicationId", "applicationVehicleClassId") REFERENCES "application_vehicle_classes"("tenantId", "applicationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "practical_training_reopenings" ADD CONSTRAINT "practical_reopenings_actor_fkey" FOREIGN KEY ("tenantId", "actorTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;



-- =============================================================================
-- Hand-written invariants (not expressible in the Prisma schema)
-- =============================================================================

ALTER TABLE "practical_training_sessions" ADD CONSTRAINT "practical_sessions_values_chk" CHECK (
  "scheduledStartAt" < "scheduledEndAt"
  AND "revision" >= 1
  AND ("capacity" IS NULL OR "capacity" BETWEEN 1 AND 1000)
  AND ("location" IS NULL OR char_length("location") BETWEEN 1 AND 200)
  AND ("notes" IS NULL OR char_length("notes") BETWEEN 1 AND 1000)
  AND ("completionNotes" IS NULL OR char_length("completionNotes") BETWEEN 1 AND 1000)
  AND ("cancellationReason" IS NULL OR char_length("cancellationReason") BETWEEN 1 AND 500)
  AND ("startOdometerException" IS NULL OR char_length(btrim("startOdometerException")) BETWEEN 1 AND 500)
  AND ("endOdometerException" IS NULL OR char_length(btrim("endOdometerException")) BETWEEN 1 AND 500)
  AND (("status" IN ('IN_PROGRESS', 'COMPLETED')) = ("actualStartAt" IS NOT NULL))
  AND (("actualStartAt" IS NULL) = ("startedByTenantUserId" IS NULL))
  AND (("status" = 'COMPLETED') = ("actualEndAt" IS NOT NULL))
  AND (("actualEndAt" IS NULL) = ("completedByTenantUserId" IS NULL))
  AND ("completedByTenantUserId" IS NULL OR "completedByTenantUserId" = "startedByTenantUserId")
  AND ("actualEndAt" IS NULL OR "actualEndAt" >= "actualStartAt")
  AND ("completionNotes" IS NULL OR "status" = 'COMPLETED')
  -- A started session has its vehicle and exactly one of: a reading, a reason.
  AND ("actualStartAt" IS NULL OR "vehicleId" IS NOT NULL)
  AND (("actualStartAt" IS NOT NULL) = (num_nonnulls("startOdometerReadingId", "startOdometerException") = 1))
  AND (("actualEndAt" IS NOT NULL) = (num_nonnulls("endOdometerReadingId", "endOdometerException") = 1))
  AND num_nonnulls("startOdometerReadingId", "startOdometerException") <= 1
  AND num_nonnulls("endOdometerReadingId", "endOdometerException") <= 1
  AND ("vehicleAccessId" IS NULL OR "actualStartAt" IS NOT NULL)
  AND (("status" = 'CANCELLED') = ("cancelledAt" IS NOT NULL))
  AND (("cancelledAt" IS NULL) = ("cancelledByTenantUserId" IS NULL))
  AND (("cancelledAt" IS NULL) = ("cancellationReason" IS NULL))
);

-- One live session per physical vehicle (it may overrun its schedule).
CREATE UNIQUE INDEX "practical_sessions_live_vehicle_key"
  ON "practical_training_sessions"("tenantId", "vehicleId")
  WHERE "status" = 'IN_PROGRESS';

-- Exactly one ordinary start and end reading per session in the vehicle ledger.
CREATE UNIQUE INDEX "vehicle_odometer_training_source_key"
  ON "vehicle_odometer_readings"("tenantId", "sourceType", "sourceId")
  WHERE "sourceType" IN ('TRAINING_SESSION_START', 'TRAINING_SESSION_END');

-- Never deleted; SCHEDULED → IN_PROGRESS → COMPLETED or SCHEDULED →
-- CANCELLED; frozen once started; the class is fixed once anyone was booked.
CREATE FUNCTION practical_session_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'practical_training_sessions rows cannot be deleted';
  END IF;
  IF OLD."status" IN ('COMPLETED', 'CANCELLED') THEN
    RAISE EXCEPTION 'practical session % is final', OLD."id";
  END IF;
  IF NEW."branchId" <> OLD."branchId" OR NEW."tenantId" <> OLD."tenantId" THEN
    RAISE EXCEPTION 'practical sessions do not move between branches';
  END IF;
  IF NEW."status" <> OLD."status" AND NOT (
    (OLD."status" = 'SCHEDULED' AND NEW."status" IN ('IN_PROGRESS', 'CANCELLED'))
    OR (OLD."status" = 'IN_PROGRESS' AND NEW."status" = 'COMPLETED')
  ) THEN
    RAISE EXCEPTION 'practical session % cannot go from % to %', OLD."id", OLD."status", NEW."status";
  END IF;
  IF (OLD."status" = 'IN_PROGRESS' OR NEW."status" = 'IN_PROGRESS') AND (
    NEW."vehicleId" IS DISTINCT FROM OLD."vehicleId"
    OR NEW."vehicleClassId" <> OLD."vehicleClassId"
    OR NEW."scheduledStartAt" <> OLD."scheduledStartAt"
    OR NEW."scheduledEndAt" <> OLD."scheduledEndAt"
    OR NEW."location" IS DISTINCT FROM OLD."location"
    OR NEW."capacity" IS DISTINCT FROM OLD."capacity"
    OR NEW."revision" <> OLD."revision"
  ) THEN
    RAISE EXCEPTION 'practical session % has started: its details are frozen', OLD."id";
  END IF;
  IF OLD."status" = 'IN_PROGRESS' AND (
    NEW."actualStartAt" IS DISTINCT FROM OLD."actualStartAt"
    OR NEW."startedByTenantUserId" IS DISTINCT FROM OLD."startedByTenantUserId"
    OR NEW."startOdometerReadingId" IS DISTINCT FROM OLD."startOdometerReadingId"
    OR NEW."startOdometerException" IS DISTINCT FROM OLD."startOdometerException"
    OR NEW."vehicleAccessId" IS DISTINCT FROM OLD."vehicleAccessId"
  ) THEN
    RAISE EXCEPTION 'practical session % keeps how it started', OLD."id";
  END IF;
  IF NEW."vehicleClassId" <> OLD."vehicleClassId" AND EXISTS (
    SELECT 1 FROM "practical_training_participants" p
    WHERE p."tenantId" = OLD."tenantId" AND p."sessionId" = OLD."id"
  ) THEN
    RAISE EXCEPTION 'practical session % has bookings: its class is fixed', OLD."id";
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "practical_sessions_guard"
  BEFORE UPDATE OR DELETE ON "practical_training_sessions"
  FOR EACH ROW EXECUTE FUNCTION practical_session_guard();

-- One current assignment per session (earlier offers and answers are kept).
CREATE UNIQUE INDEX "practical_assignments_current_key"
  ON "practical_instructor_assignments"("tenantId", "sessionId")
  WHERE "supersededAt" IS NULL;

ALTER TABLE "practical_instructor_assignments" ADD CONSTRAINT "practical_assignments_values_chk" CHECK (
  "sessionRevision" >= 1
  AND ("note" IS NULL OR char_length("note") BETWEEN 1 AND 500)
  AND ("responseReason" IS NULL OR char_length(btrim("responseReason")) BETWEEN 1 AND 500)
  AND ("supersededReason" IS NULL OR char_length("supersededReason") BETWEEN 1 AND 500)
  AND (("status" = 'PENDING_ACCEPTANCE') = ("respondedAt" IS NULL))
  AND (("respondedAt" IS NULL) = ("respondedByTenantUserId" IS NULL))
  AND (("status" IN ('ACCEPTED', 'WITHDRAWN')) = ("acceptedAt" IS NOT NULL))
  AND (("status" IN ('DECLINED', 'WITHDRAWN')) = ("responseReason" IS NOT NULL))
  AND (("supersededAt" IS NULL) = ("supersededReason" IS NULL))
);

CREATE FUNCTION practical_assignment_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'practical_instructor_assignments rows cannot be deleted';
  END IF;
  IF OLD."supersededAt" IS NOT NULL THEN
    RAISE EXCEPTION 'practical assignment % was superseded and is final', OLD."id";
  END IF;
  IF NEW."sessionId" <> OLD."sessionId"
     OR NEW."tenantId" <> OLD."tenantId"
     OR NEW."instructorProfileId" <> OLD."instructorProfileId"
     OR NEW."sessionRevision" <> OLD."sessionRevision"
     OR NEW."assignedAt" <> OLD."assignedAt"
     OR NEW."assignedByTenantUserId" <> OLD."assignedByTenantUserId" THEN
    RAISE EXCEPTION 'practical assignment % keeps who and what it was for', OLD."id";
  END IF;
  IF NEW."status" <> OLD."status" AND NOT (
    (OLD."status" = 'PENDING_ACCEPTANCE' AND NEW."status" IN ('ACCEPTED', 'DECLINED'))
    OR (OLD."status" = 'ACCEPTED' AND NEW."status" = 'WITHDRAWN')
  ) THEN
    RAISE EXCEPTION 'practical assignment % cannot go from % to %', OLD."id", OLD."status", NEW."status";
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "practical_assignments_guard"
  BEFORE UPDATE OR DELETE ON "practical_instructor_assignments"
  FOR EACH ROW EXECUTE FUNCTION practical_assignment_guard();

-- One live booking per requested class and session (cancelled rows are kept).
CREATE UNIQUE INDEX "practical_participants_live_key"
  ON "practical_training_participants"("sessionId", "applicationVehicleClassId")
  WHERE "attendanceStatus" <> 'CANCELLED';

ALTER TABLE "practical_training_participants" ADD CONSTRAINT "practical_participants_values_chk" CHECK (
  "cycle" >= 1
  AND (("attendanceStatus" = 'ATTENDED') = ("attendedAt" IS NOT NULL))
  AND (("attendanceStatus" = 'ATTENDED') = ("attendanceSource" IS NOT NULL))
  AND (("attendanceStatus" IN ('ATTENDED', 'ABSENT')) = ("attendanceRecordedAt" IS NOT NULL))
  AND (("attendanceRecordedAt" IS NULL) = ("attendanceRecordedByTenantUserId" IS NULL))
  AND ("attendanceStatus" = 'ABSENT' OR "absenceNotes" IS NULL)
  AND ("absenceNotes" IS NULL OR char_length("absenceNotes") BETWEEN 1 AND 500)
  AND ("attendanceStatus" = 'ATTENDED' OR "noDrivingReason" IS NULL)
  AND ("noDrivingReason" IS NULL OR char_length(btrim("noDrivingReason")) BETWEEN 1 AND 500)
  -- An outcome needs attendance, driving and a feedback note.
  AND ("outcome" IS NULL OR ("attendanceStatus" = 'ATTENDED' AND "noDrivingReason" IS NULL))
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

CREATE FUNCTION practical_participant_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'practical_training_participants rows cannot be deleted';
  END IF;
  IF OLD."attendanceStatus" = 'CANCELLED' THEN
    RAISE EXCEPTION 'practical booking % was cancelled and is final', OLD."id";
  END IF;
  IF NEW."sessionId" <> OLD."sessionId"
     OR NEW."tenantId" <> OLD."tenantId"
     OR NEW."applicationId" <> OLD."applicationId"
     OR NEW."applicationVehicleClassId" <> OLD."applicationVehicleClassId"
     OR NEW."applicationStageId" <> OLD."applicationStageId" THEN
    RAISE EXCEPTION 'practical booking % keeps its session and class', OLD."id";
  END IF;
  -- Only an outstanding booking moves forward to a reopened cycle.
  IF NEW."cycle" <> OLD."cycle" AND NOT (
    OLD."attendanceStatus" = 'PENDING' AND NEW."attendanceStatus" = 'PENDING'
    AND NEW."cycle" > OLD."cycle"
  ) THEN
    RAISE EXCEPTION 'practical booking % keeps its cycle', OLD."id";
  END IF;
  -- Someone who drove was there: neither absent nor cancelled.
  IF NEW."attendanceStatus" <> 'ATTENDED' AND NEW."attendanceStatus" <> OLD."attendanceStatus"
     AND EXISTS (
       SELECT 1 FROM "practical_training_activities" a
       WHERE a."tenantId" = OLD."tenantId" AND a."participantId" = OLD."id"
     ) THEN
    RAISE EXCEPTION 'practical booking % has driving turns', OLD."id";
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "practical_participants_guard"
  BEFORE UPDATE OR DELETE ON "practical_training_participants"
  FOR EACH ROW EXECUTE FUNCTION practical_participant_guard();

-- At most one open driving turn per applicant, instructor and vehicle.
CREATE UNIQUE INDEX "practical_activities_open_customer_key"
  ON "practical_training_activities"("tenantId", "customerId")
  WHERE "endedAt" IS NULL;
CREATE UNIQUE INDEX "practical_activities_open_instructor_key"
  ON "practical_training_activities"("tenantId", "instructorProfileId")
  WHERE "endedAt" IS NULL;
CREATE UNIQUE INDEX "practical_activities_open_vehicle_key"
  ON "practical_training_activities"("tenantId", "vehicleId")
  WHERE "endedAt" IS NULL;

ALTER TABLE "practical_training_activities" ADD CONSTRAINT "practical_activities_values_chk" CHECK (
  (("endedAt" IS NULL) = ("endedByTenantUserId" IS NULL))
  AND (("endedAt" IS NULL) = ("durationSeconds" IS NULL))
  AND ("endedAt" IS NULL OR "endedAt" >= "startedAt")
  AND ("endedAt" IS NULL OR "durationSeconds" = floor(extract(epoch FROM ("endedAt" - "startedAt")))::int)
  AND ("notes" IS NULL OR char_length("notes") BETWEEN 1 AND 1000)
  AND (("authorization" = 'EXISTING_LICENCE_CONFIRMED') = ("existingLicenceNote" IS NOT NULL))
  AND ("existingLicenceNote" IS NULL OR char_length(btrim("existingLicenceNote")) BETWEEN 1 AND 500)
  AND (("authorization" = 'LEARNER_PERMIT') = ("permitEntitlementId" IS NOT NULL))
);

-- A turn belongs to its session's vehicle and its application's customer,
-- so no other identity can slip past the exclusivity indexes.
CREATE FUNCTION practical_activity_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'practical_training_activities rows cannot be deleted';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (
      SELECT 1 FROM "practical_training_sessions" s
      JOIN "practical_instructor_assignments" i
        ON i."tenantId" = s."tenantId" AND i."sessionId" = s."id" AND i."supersededAt" IS NULL
      JOIN "licence_applications" l
        ON l."tenantId" = s."tenantId" AND l."id" = NEW."applicationId"
      WHERE s."tenantId" = NEW."tenantId" AND s."id" = NEW."sessionId"
        AND s."status" = 'IN_PROGRESS'
        AND s."vehicleId" = NEW."vehicleId"
        AND i."instructorProfileId" = NEW."instructorProfileId"
        AND l."customerId" = NEW."customerId"
    ) THEN
      RAISE EXCEPTION 'a driving turn needs its running session, vehicle, instructor and customer';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."tenantId" <> OLD."tenantId"
     OR NEW."sessionId" <> OLD."sessionId"
     OR NEW."applicationId" <> OLD."applicationId"
     OR NEW."participantId" <> OLD."participantId"
     OR NEW."customerId" <> OLD."customerId"
     OR NEW."instructorProfileId" <> OLD."instructorProfileId"
     OR NEW."vehicleId" <> OLD."vehicleId"
     OR NEW."startedByTenantUserId" <> OLD."startedByTenantUserId"
     OR NEW."authorization" <> OLD."authorization" THEN
    RAISE EXCEPTION 'driving turn % keeps who drove what', OLD."id";
  END IF;
  IF OLD."endedAt" IS NOT NULL AND (
    NEW."endedAt" IS NULL OR NEW."endedByTenantUserId" <> OLD."endedByTenantUserId"
  ) THEN
    RAISE EXCEPTION 'driving turn % has ended', OLD."id";
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "practical_activities_guard"
  BEFORE INSERT OR UPDATE OR DELETE ON "practical_training_activities"
  FOR EACH ROW EXECUTE FUNCTION practical_activity_guard();

ALTER TABLE "practical_training_participant_events" ADD CONSTRAINT "practical_events_values_chk" CHECK (
  ("notes" IS NULL OR char_length("notes") BETWEEN 1 AND 1000)
  AND ("feedback" IS NULL OR char_length("feedback") BETWEEN 1 AND 1000)
  AND ("kind" NOT IN ('OUTCOME_RECORDED', 'OUTCOME_CORRECTED') OR ("outcome" IS NOT NULL AND "feedback" IS NOT NULL))
  AND ("kind" NOT IN ('CANCELLED', 'NO_DRIVING_RECORDED', 'ATTENDANCE_CORRECTED', 'OUTCOME_CORRECTED', 'TURN_CORRECTED') OR "notes" IS NOT NULL)
  AND (("kind" IN ('TURN_STARTED', 'TURN_ENDED', 'TURN_CORRECTED')) = ("activityId" IS NOT NULL))
  AND (("kind" = 'TURN_CORRECTED') = ("previousStartedAt" IS NOT NULL))
);

ALTER TABLE "practical_training_reopenings" ADD CONSTRAINT "practical_reopenings_values_chk" CHECK (
  "cycle" >= 2 AND char_length("reason") BETWEEN 1 AND 500
);

CREATE TRIGGER "practical_events_append_only"
  BEFORE UPDATE OR DELETE ON "practical_training_participant_events"
  FOR EACH ROW EXECUTE FUNCTION application_finance_prevent_modification();
CREATE TRIGGER "practical_reopenings_append_only"
  BEFORE UPDATE OR DELETE ON "practical_training_reopenings"
  FOR EACH ROW EXECUTE FUNCTION application_finance_prevent_modification();
