-- Application stages, stage determinations and guideline acknowledgements
-- (Chunk 9D); hold fields on licence applications.

-- CreateEnum
CREATE TYPE "StageProgressStatus" AS ENUM ('PENDING', 'IN_PROGRESS', 'COMPLETED');

-- CreateEnum
CREATE TYPE "StageDeterminationKind" AS ENUM ('CONFIRMED', 'FOLLOWED_WRITTEN_TEST', 'RESET');

-- CreateEnum
CREATE TYPE "EligibilityOutcome" AS ENUM ('MET', 'NOT_MET', 'UNKNOWN', 'NOT_YET_APPLICABLE', 'NOT_EVALUATED');

-- AlterTable
ALTER TABLE "licence_applications" ADD COLUMN     "heldAt" TIMESTAMP(3),
ADD COLUMN     "holdReason" TEXT;

-- CreateTable
CREATE TABLE "application_stages" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "applicationId" UUID NOT NULL,
    "stageRequirementId" UUID NOT NULL,
    "stageType" "ApplicationStageType" NOT NULL,
    "applicationVehicleClassId" UUID,
    "configuredApplicability" "StageApplicability" NOT NULL,
    "resolvedApplicability" "StageApplicability",
    "progressStatus" "StageProgressStatus" NOT NULL DEFAULT 'PENDING',
    "determinedByTenantUserId" UUID,
    "determinedAt" TIMESTAMP(3),
    "determinationNotes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "application_stages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "application_stage_determinations" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "applicationId" UUID NOT NULL,
    "stageId" UUID NOT NULL,
    "kind" "StageDeterminationKind" NOT NULL,
    "resolvedApplicability" "StageApplicability",
    "notes" TEXT NOT NULL,
    "actorTenantUserId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "application_stage_determinations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "application_eligibility_acknowledgements" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "applicationId" UUID NOT NULL,
    "eligibilityRuleId" UUID NOT NULL,
    "scopeKey" TEXT NOT NULL,
    "applicationVehicleClassId" UUID,
    "evaluationPoint" "EligibilityEvaluationPoint" NOT NULL,
    "outcome" "EligibilityOutcome" NOT NULL,
    "evaluatedForDate" DATE,
    "evidence" JSONB NOT NULL,
    "fingerprint" CHAR(64) NOT NULL,
    "notes" TEXT,
    "acknowledgedByTenantUserId" UUID NOT NULL,
    "acknowledgedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "application_eligibility_acknowledgements_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "application_stages_tenantId_applicationId_idx" ON "application_stages"("tenantId", "applicationId");

-- CreateIndex
CREATE INDEX "application_stages_stageRequirementId_idx" ON "application_stages"("stageRequirementId");

-- CreateIndex
CREATE INDEX "application_stages_tenantId_applicationId_applicationVehicl_idx" ON "application_stages"("tenantId", "applicationId", "applicationVehicleClassId");

-- CreateIndex
CREATE INDEX "application_stages_tenantId_determinedByTenantUserId_idx" ON "application_stages"("tenantId", "determinedByTenantUserId");

-- CreateIndex
CREATE UNIQUE INDEX "application_stages_tenantId_applicationId_id_key" ON "application_stages"("tenantId", "applicationId", "id");

-- CreateIndex
CREATE INDEX "application_stage_determinations_tenantId_applicationId_sta_idx" ON "application_stage_determinations"("tenantId", "applicationId", "stageId", "createdAt");

-- CreateIndex
CREATE INDEX "application_stage_determinations_tenantId_actorTenantUserId_idx" ON "application_stage_determinations"("tenantId", "actorTenantUserId");

-- CreateIndex
CREATE INDEX "application_eligibility_acks_rule_scope_idx" ON "application_eligibility_acknowledgements"("tenantId", "applicationId", "eligibilityRuleId", "scopeKey", "acknowledgedAt");

-- CreateIndex
CREATE INDEX "application_eligibility_acknowledgements_eligibilityRuleId_idx" ON "application_eligibility_acknowledgements"("eligibilityRuleId");

-- CreateIndex
CREATE INDEX "application_eligibility_acks_class_idx" ON "application_eligibility_acknowledgements"("tenantId", "applicationId", "applicationVehicleClassId");

-- CreateIndex
CREATE INDEX "application_eligibility_acknowledgements_tenantId_acknowled_idx" ON "application_eligibility_acknowledgements"("tenantId", "acknowledgedByTenantUserId");

-- AddForeignKey
ALTER TABLE "application_stages" ADD CONSTRAINT "application_stages_tenantId_applicationId_fkey" FOREIGN KEY ("tenantId", "applicationId") REFERENCES "licence_applications"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_stages" ADD CONSTRAINT "application_stages_stageRequirementId_fkey" FOREIGN KEY ("stageRequirementId") REFERENCES "application_type_stage_requirements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_stages" ADD CONSTRAINT "application_stages_class_fkey" FOREIGN KEY ("tenantId", "applicationId", "applicationVehicleClassId") REFERENCES "application_vehicle_classes"("tenantId", "applicationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_stages" ADD CONSTRAINT "application_stages_tenantId_determinedByTenantUserId_fkey" FOREIGN KEY ("tenantId", "determinedByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_stage_determinations" ADD CONSTRAINT "application_stage_determinations_tenantId_applicationId_fkey" FOREIGN KEY ("tenantId", "applicationId") REFERENCES "licence_applications"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_stage_determinations" ADD CONSTRAINT "application_stage_determinations_stage_fkey" FOREIGN KEY ("tenantId", "applicationId", "stageId") REFERENCES "application_stages"("tenantId", "applicationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_stage_determinations" ADD CONSTRAINT "application_stage_determinations_tenantId_actorTenantUserI_fkey" FOREIGN KEY ("tenantId", "actorTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_eligibility_acknowledgements" ADD CONSTRAINT "application_eligibility_acknowledgements_tenantId_applicat_fkey" FOREIGN KEY ("tenantId", "applicationId") REFERENCES "licence_applications"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_eligibility_acknowledgements" ADD CONSTRAINT "application_eligibility_acknowledgements_eligibilityRuleId_fkey" FOREIGN KEY ("eligibilityRuleId") REFERENCES "application_type_eligibility_rules"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_eligibility_acknowledgements" ADD CONSTRAINT "application_eligibility_acknowledgements_class_fkey" FOREIGN KEY ("tenantId", "applicationId", "applicationVehicleClassId") REFERENCES "application_vehicle_classes"("tenantId", "applicationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_eligibility_acknowledgements" ADD CONSTRAINT "application_eligibility_acknowledgements_tenantId_acknowle_fkey" FOREIGN KEY ("tenantId", "acknowledgedByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- =============================================================================
-- Hand-written constraints
-- =============================================================================

-- One stage per application and requirement (shared), or per requirement
-- and requested class (class-level). Separate indexes: NULLs are distinct.
CREATE UNIQUE INDEX "application_stages_shared_key"
  ON "application_stages"("applicationId", "stageRequirementId")
  WHERE "applicationVehicleClassId" IS NULL;
CREATE UNIQUE INDEX "application_stages_class_key"
  ON "application_stages"("applicationId", "stageRequirementId", "applicationVehicleClassId")
  WHERE "applicationVehicleClassId" IS NOT NULL;

ALTER TABLE "application_stages" ADD CONSTRAINT "application_stages_values_chk" CHECK (
  -- Practical training and tests are per class; everything else is shared.
  ("stageType" IN ('PRACTICAL_TRAINING', 'PRACTICAL_TEST')) = ("applicationVehicleClassId" IS NOT NULL)
  -- Only CONDITIONAL stages are determined, and never to CONDITIONAL.
  AND ("resolvedApplicability" IS NULL OR "configuredApplicability" = 'CONDITIONAL')
  AND ("resolvedApplicability" IS NULL OR "resolvedApplicability" <> 'CONDITIONAL')
  AND ("resolvedApplicability" IS NULL) = ("determinedAt" IS NULL)
  AND ("determinedAt" IS NULL) = ("determinedByTenantUserId" IS NULL)
  AND ("determinedAt" IS NULL) = ("determinationNotes" IS NULL)
  AND ("determinationNotes" IS NULL OR char_length("determinationNotes") BETWEEN 1 AND 1000)
);

ALTER TABLE "application_stage_determinations" ADD CONSTRAINT "application_stage_determinations_values_chk" CHECK (
  char_length("notes") BETWEEN 1 AND 1000
  AND ("kind" = 'RESET') = ("resolvedApplicability" IS NULL)
  AND ("resolvedApplicability" IS NULL OR "resolvedApplicability" <> 'CONDITIONAL')
);

ALTER TABLE "application_eligibility_acknowledgements" ADD CONSTRAINT "application_eligibility_acknowledgements_values_chk" CHECK (
  ("scopeKey" = 'application') = ("applicationVehicleClassId" IS NULL)
  AND ("scopeKey" = 'application' OR "scopeKey" ~ '^class:[0-9a-f-]{36}$')
  AND "fingerprint" ~ '^[0-9a-f]{64}$'
  AND ("notes" IS NULL OR char_length("notes") BETWEEN 1 AND 1000)
);

ALTER TABLE "licence_applications" ADD CONSTRAINT "licence_applications_hold_chk" CHECK (
  ("status" = 'ON_HOLD') = ("heldAt" IS NOT NULL)
  AND ("heldAt" IS NULL) = ("holdReason" IS NULL)
  AND ("holdReason" IS NULL OR char_length("holdReason") BETWEEN 1 AND 500)
);

-- Determination history and acknowledgements are append-only.
CREATE TRIGGER "application_stage_determinations_append_only"
  BEFORE UPDATE OR DELETE ON "application_stage_determinations"
  FOR EACH ROW EXECUTE FUNCTION application_finance_prevent_modification();
CREATE TRIGGER "application_eligibility_acknowledgements_append_only"
  BEFORE UPDATE OR DELETE ON "application_eligibility_acknowledgements"
  FOR EACH ROW EXECUTE FUNCTION application_finance_prevent_modification();

-- Stages for applications created before this migration (development data).
INSERT INTO "application_stages" (
  "id", "tenantId", "applicationId", "stageRequirementId", "stageType",
  "applicationVehicleClassId", "configuredApplicability", "progressStatus",
  "createdAt", "updatedAt"
)
SELECT gen_random_uuid(), a."tenantId", a."id", r."id", r."stageType", NULL,
  r."applicability", 'PENDING', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "licence_applications" a
JOIN "application_type_stage_requirements" r ON r."versionId" = a."applicationTypeVersionId"
WHERE r."stageType" NOT IN ('PRACTICAL_TRAINING', 'PRACTICAL_TEST');

INSERT INTO "application_stages" (
  "id", "tenantId", "applicationId", "stageRequirementId", "stageType",
  "applicationVehicleClassId", "configuredApplicability", "progressStatus",
  "createdAt", "updatedAt"
)
SELECT gen_random_uuid(), a."tenantId", a."id", r."id", r."stageType", c."id",
  r."applicability", 'PENDING', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "licence_applications" a
JOIN "application_type_stage_requirements" r ON r."versionId" = a."applicationTypeVersionId"
JOIN "application_vehicle_classes" c ON c."tenantId" = a."tenantId" AND c."applicationId" = a."id"
WHERE r."stageType" IN ('PRACTICAL_TRAINING', 'PRACTICAL_TEST');
