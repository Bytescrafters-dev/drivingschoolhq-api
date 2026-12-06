-- Regulatory configuration (Chunk 9A): application types, document types,
-- immutable versions and their classes, documents, stages and advisory rules.

-- CreateEnum
CREATE TYPE "LicenceApplicationTypeStatus" AS ENUM ('ACTIVE', 'INACTIVE');

-- CreateEnum
CREATE TYPE "RegulatoryVersionStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'RETIRED');

-- CreateEnum
CREATE TYPE "ApplicationStageType" AS ENUM ('MEDICAL_ASSESSMENT', 'THEORY_TRAINING', 'WRITTEN_TEST', 'LEARNER_PERMIT', 'PRACTICAL_TRAINING', 'PRACTICAL_TEST', 'LICENCE_ISSUANCE');

-- CreateEnum
CREATE TYPE "StageApplicability" AS ENUM ('REQUIRED', 'OPTIONAL', 'EXEMPT', 'CONDITIONAL');

-- CreateEnum
CREATE TYPE "EligibilityRuleType" AS ENUM ('INFORMATIONAL', 'MINIMUM_AGE', 'MINIMUM_HEIGHT', 'EXISTING_LICENCE_REQUIRED', 'EXISTING_VEHICLE_CLASS_REQUIRED', 'MINIMUM_LICENCE_HOLDING_PERIOD', 'MINIMUM_PERMIT_HOLDING_PERIOD', 'MAXIMUM_PERMIT_VALIDITY', 'MAXIMUM_MEDICAL_CERTIFICATE_AGE');

-- CreateEnum
CREATE TYPE "EligibilityEvaluationPoint" AS ENUM ('REGISTRATION', 'DMT_APPLICATION', 'MEDICAL_ASSESSMENT', 'WRITTEN_TEST', 'LEARNER_PERMIT', 'PRACTICAL_TEST');

-- CreateTable
CREATE TABLE "licence_application_types" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "status" "LicenceApplicationTypeStatus" NOT NULL DEFAULT 'ACTIVE',
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "licence_application_types_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "document_types" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "document_types_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "licence_application_type_versions" (
    "id" UUID NOT NULL,
    "applicationTypeId" UUID NOT NULL,
    "versionNumber" INTEGER NOT NULL,
    "status" "RegulatoryVersionStatus" NOT NULL DEFAULT 'DRAFT',
    "instructions" TEXT,
    "collectsExistingLicence" BOOLEAN NOT NULL DEFAULT false,
    "changeSummary" TEXT,
    "regulatorySource" TEXT,
    "verificationNotes" TEXT,
    "basedOnVersionId" UUID,
    "effectiveFrom" TIMESTAMP(3),
    "publishedAt" TIMESTAMP(3),
    "publishedById" UUID,
    "retiredAt" TIMESTAMP(3),
    "retiredById" UUID,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "licence_application_type_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "application_type_vehicle_classes" (
    "versionId" UUID NOT NULL,
    "vehicleClassId" UUID NOT NULL,

    CONSTRAINT "application_type_vehicle_classes_pkey" PRIMARY KEY ("versionId","vehicleClassId")
);

-- CreateTable
CREATE TABLE "application_type_document_requirements" (
    "id" UUID NOT NULL,
    "versionId" UUID NOT NULL,
    "documentTypeId" UUID NOT NULL,
    "isRequired" BOOLEAN NOT NULL,
    "label" TEXT NOT NULL,
    "instructions" TEXT,
    "sortOrder" INTEGER NOT NULL,

    CONSTRAINT "application_type_document_requirements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "application_type_stage_requirements" (
    "id" UUID NOT NULL,
    "versionId" UUID NOT NULL,
    "stageType" "ApplicationStageType" NOT NULL,
    "applicability" "StageApplicability" NOT NULL,
    "instructions" TEXT,
    "sortOrder" INTEGER NOT NULL,

    CONSTRAINT "application_type_stage_requirements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "application_type_eligibility_rules" (
    "id" UUID NOT NULL,
    "versionId" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "ruleType" "EligibilityRuleType" NOT NULL,
    "parameters" JSONB NOT NULL,
    "evaluationPoint" "EligibilityEvaluationPoint" NOT NULL,
    "requiresAcknowledgement" BOOLEAN NOT NULL,
    "sortOrder" INTEGER NOT NULL,
    "regulatoryReference" TEXT,
    "verificationNote" TEXT,

    CONSTRAINT "application_type_eligibility_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "application_type_eligibility_rule_vehicle_classes" (
    "ruleId" UUID NOT NULL,
    "vehicleClassId" UUID NOT NULL,

    CONSTRAINT "application_type_eligibility_rule_vehicle_classes_pkey" PRIMARY KEY ("ruleId","vehicleClassId")
);

-- CreateIndex
CREATE UNIQUE INDEX "licence_application_types_code_key" ON "licence_application_types"("code");

-- CreateIndex
CREATE INDEX "licence_application_types_status_sortOrder_idx" ON "licence_application_types"("status", "sortOrder");

-- CreateIndex
CREATE UNIQUE INDEX "document_types_code_key" ON "document_types"("code");

-- CreateIndex
CREATE INDEX "licence_application_type_versions_applicationTypeId_status_idx" ON "licence_application_type_versions"("applicationTypeId", "status");

-- CreateIndex
CREATE INDEX "licence_application_type_versions_basedOnVersionId_idx" ON "licence_application_type_versions"("basedOnVersionId");

-- CreateIndex
CREATE INDEX "licence_application_type_versions_publishedById_idx" ON "licence_application_type_versions"("publishedById");

-- CreateIndex
CREATE INDEX "licence_application_type_versions_retiredById_idx" ON "licence_application_type_versions"("retiredById");

-- CreateIndex
CREATE INDEX "licence_application_type_versions_createdById_idx" ON "licence_application_type_versions"("createdById");

-- CreateIndex
CREATE UNIQUE INDEX "licence_application_type_versions_applicationTypeId_version_key" ON "licence_application_type_versions"("applicationTypeId", "versionNumber");

-- CreateIndex
CREATE INDEX "application_type_vehicle_classes_vehicleClassId_idx" ON "application_type_vehicle_classes"("vehicleClassId");

-- CreateIndex
CREATE INDEX "application_type_document_requirements_documentTypeId_idx" ON "application_type_document_requirements"("documentTypeId");

-- CreateIndex
CREATE UNIQUE INDEX "application_type_document_requirements_versionId_documentTy_key" ON "application_type_document_requirements"("versionId", "documentTypeId");

-- CreateIndex
CREATE UNIQUE INDEX "application_type_stage_requirements_versionId_stageType_key" ON "application_type_stage_requirements"("versionId", "stageType");

-- CreateIndex
CREATE UNIQUE INDEX "application_type_eligibility_rules_versionId_code_key" ON "application_type_eligibility_rules"("versionId", "code");

-- CreateIndex
CREATE INDEX "application_type_eligibility_rule_vehicle_classes_vehicleCl_idx" ON "application_type_eligibility_rule_vehicle_classes"("vehicleClassId");

-- AddForeignKey
ALTER TABLE "licence_application_type_versions" ADD CONSTRAINT "licence_application_type_versions_applicationTypeId_fkey" FOREIGN KEY ("applicationTypeId") REFERENCES "licence_application_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "licence_application_type_versions" ADD CONSTRAINT "licence_application_type_versions_basedOnVersionId_fkey" FOREIGN KEY ("basedOnVersionId") REFERENCES "licence_application_type_versions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "licence_application_type_versions" ADD CONSTRAINT "licence_application_type_versions_publishedById_fkey" FOREIGN KEY ("publishedById") REFERENCES "platform_admin_users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "licence_application_type_versions" ADD CONSTRAINT "licence_application_type_versions_retiredById_fkey" FOREIGN KEY ("retiredById") REFERENCES "platform_admin_users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "licence_application_type_versions" ADD CONSTRAINT "licence_application_type_versions_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "platform_admin_users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_type_vehicle_classes" ADD CONSTRAINT "application_type_vehicle_classes_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "licence_application_type_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_type_vehicle_classes" ADD CONSTRAINT "application_type_vehicle_classes_vehicleClassId_fkey" FOREIGN KEY ("vehicleClassId") REFERENCES "vehicle_classes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_type_document_requirements" ADD CONSTRAINT "application_type_document_requirements_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "licence_application_type_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_type_document_requirements" ADD CONSTRAINT "application_type_document_requirements_documentTypeId_fkey" FOREIGN KEY ("documentTypeId") REFERENCES "document_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_type_stage_requirements" ADD CONSTRAINT "application_type_stage_requirements_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "licence_application_type_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_type_eligibility_rules" ADD CONSTRAINT "application_type_eligibility_rules_versionId_fkey" FOREIGN KEY ("versionId") REFERENCES "licence_application_type_versions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_type_eligibility_rule_vehicle_classes" ADD CONSTRAINT "application_type_eligibility_rule_vehicle_classes_ruleId_fkey" FOREIGN KEY ("ruleId") REFERENCES "application_type_eligibility_rules"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_type_eligibility_rule_vehicle_classes" ADD CONSTRAINT "application_type_eligibility_rule_vehicle_classes_vehicleC_fkey" FOREIGN KEY ("vehicleClassId") REFERENCES "vehicle_classes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- =============================================================================
-- Hand-written constraints
-- =============================================================================

-- Codes are stable identifiers: uppercase letters, digits and underscores.
ALTER TABLE "licence_application_types" ADD CONSTRAINT "licence_application_types_values_chk" CHECK (
  "code" ~ '^[A-Z][A-Z0-9_]{1,49}$'
  AND char_length("name") BETWEEN 1 AND 100
  AND ("description" IS NULL OR char_length("description") <= 1000)
  AND "sortOrder" >= 0
);

ALTER TABLE "document_types" ADD CONSTRAINT "document_types_values_chk" CHECK (
  "code" ~ '^[A-Z][A-Z0-9_]{1,49}$'
  AND char_length("name") BETWEEN 1 AND 100
  AND ("description" IS NULL OR char_length("description") <= 1000)
  AND "sortOrder" >= 0
);

-- Publication and retirement metadata match the status.
ALTER TABLE "licence_application_type_versions" ADD CONSTRAINT "licence_application_type_versions_lifecycle_chk" CHECK (
  "versionNumber" >= 1
  AND ("status" = 'DRAFT') = ("publishedAt" IS NULL)
  AND ("status" = 'DRAFT') = ("effectiveFrom" IS NULL)
  AND ("status" = 'DRAFT') = ("publishedById" IS NULL)
  AND ("status" = 'RETIRED') = ("retiredAt" IS NOT NULL)
  AND ("status" = 'RETIRED') = ("retiredById" IS NOT NULL)
);

ALTER TABLE "licence_application_type_versions" ADD CONSTRAINT "licence_application_type_versions_text_chk" CHECK (
  ("instructions" IS NULL OR char_length("instructions") <= 2000)
  AND ("changeSummary" IS NULL OR char_length("changeSummary") <= 2000)
  AND ("regulatorySource" IS NULL OR char_length("regulatorySource") <= 2000)
  AND ("verificationNotes" IS NULL OR char_length("verificationNotes") <= 5000)
);

-- At most one draft per application type.
CREATE UNIQUE INDEX "licence_application_type_versions_one_draft_key"
  ON "licence_application_type_versions"("applicationTypeId")
  WHERE "status" = 'DRAFT';

-- One effective date per type among versions that took (or will take)
-- effect; a version retired before its effective date never applies. Also
-- serves the "latest effective version" lookup.
CREATE UNIQUE INDEX "licence_application_type_versions_effective_key"
  ON "licence_application_type_versions"("applicationTypeId", "effectiveFrom")
  WHERE "effectiveFrom" IS NOT NULL
    AND ("retiredAt" IS NULL OR "retiredAt" > "effectiveFrom");

ALTER TABLE "application_type_document_requirements" ADD CONSTRAINT "application_type_document_requirements_values_chk" CHECK (
  char_length("label") BETWEEN 1 AND 200
  AND ("instructions" IS NULL OR char_length("instructions") <= 2000)
  AND "sortOrder" >= 0
);

ALTER TABLE "application_type_stage_requirements" ADD CONSTRAINT "application_type_stage_requirements_values_chk" CHECK (
  ("instructions" IS NULL OR char_length("instructions") <= 2000)
  AND "sortOrder" >= 0
);

ALTER TABLE "application_type_eligibility_rules" ADD CONSTRAINT "application_type_eligibility_rules_values_chk" CHECK (
  "code" ~ '^[A-Z][A-Z0-9_]{1,49}$'
  AND char_length("title") BETWEEN 1 AND 200
  AND ("description" IS NULL OR char_length("description") <= 2000)
  AND jsonb_typeof("parameters") = 'object'
  AND "sortOrder" >= 0
  AND ("regulatoryReference" IS NULL OR char_length("regulatoryReference") <= 1000)
  AND ("verificationNote" IS NULL OR char_length("verificationNote") <= 2000)
);

-- =============================================================================
-- Immutability of published configuration (defence in depth; the service
-- enforces the same rules with clear errors). TRUNCATE bypasses row triggers.
-- =============================================================================

CREATE FUNCTION "regulatory_version_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."status" <> 'DRAFT' THEN
      RAISE EXCEPTION 'Published regulatory version % cannot be deleted', OLD."id"
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD."status" = 'DRAFT' THEN
    RETURN NEW;
  END IF;
  -- The only change to a published version is retirement.
  IF OLD."status" = 'PUBLISHED' AND NEW."status" = 'RETIRED'
     AND (NEW."applicationTypeId", NEW."versionNumber", NEW."instructions",
          NEW."collectsExistingLicence", NEW."changeSummary",
          NEW."regulatorySource", NEW."verificationNotes",
          NEW."basedOnVersionId", NEW."effectiveFrom", NEW."publishedAt",
          NEW."publishedById", NEW."createdById", NEW."createdAt")
     IS NOT DISTINCT FROM
         (OLD."applicationTypeId", OLD."versionNumber", OLD."instructions",
          OLD."collectsExistingLicence", OLD."changeSummary",
          OLD."regulatorySource", OLD."verificationNotes",
          OLD."basedOnVersionId", OLD."effectiveFrom", OLD."publishedAt",
          OLD."publishedById", OLD."createdById", OLD."createdAt")
  THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Regulatory version % is % and immutable', OLD."id", OLD."status"
    USING ERRCODE = 'check_violation';
END;
$$;

CREATE TRIGGER "licence_application_type_versions_guard"
  BEFORE UPDATE OR DELETE ON "licence_application_type_versions"
  FOR EACH ROW EXECUTE FUNCTION "regulatory_version_guard"();

-- Children of a version (rows carrying "versionId").
CREATE FUNCTION "regulatory_version_child_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  ids uuid[];
BEGIN
  IF TG_OP = 'INSERT' THEN
    ids := ARRAY[NEW."versionId"];
  ELSIF TG_OP = 'UPDATE' THEN
    ids := ARRAY[OLD."versionId", NEW."versionId"];
  ELSE
    ids := ARRAY[OLD."versionId"];
  END IF;
  -- A cascading delete of a draft finds no parent row and passes.
  IF EXISTS (
    SELECT 1 FROM "licence_application_type_versions"
    WHERE "id" = ANY(ids) AND "status" <> 'DRAFT'
  ) THEN
    RAISE EXCEPTION 'Configuration of a published regulatory version is immutable'
      USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "application_type_vehicle_classes_guard"
  BEFORE INSERT OR UPDATE OR DELETE ON "application_type_vehicle_classes"
  FOR EACH ROW EXECUTE FUNCTION "regulatory_version_child_guard"();
CREATE TRIGGER "application_type_document_requirements_guard"
  BEFORE INSERT OR UPDATE OR DELETE ON "application_type_document_requirements"
  FOR EACH ROW EXECUTE FUNCTION "regulatory_version_child_guard"();
CREATE TRIGGER "application_type_stage_requirements_guard"
  BEFORE INSERT OR UPDATE OR DELETE ON "application_type_stage_requirements"
  FOR EACH ROW EXECUTE FUNCTION "regulatory_version_child_guard"();
CREATE TRIGGER "application_type_eligibility_rules_guard"
  BEFORE INSERT OR UPDATE OR DELETE ON "application_type_eligibility_rules"
  FOR EACH ROW EXECUTE FUNCTION "regulatory_version_child_guard"();

-- Rule class scopes reach their version through the rule.
CREATE FUNCTION "regulatory_rule_class_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  ids uuid[];
BEGIN
  IF TG_OP = 'INSERT' THEN
    ids := ARRAY[NEW."ruleId"];
  ELSIF TG_OP = 'UPDATE' THEN
    ids := ARRAY[OLD."ruleId", NEW."ruleId"];
  ELSE
    ids := ARRAY[OLD."ruleId"];
  END IF;
  IF EXISTS (
    SELECT 1 FROM "application_type_eligibility_rules" r
    JOIN "licence_application_type_versions" v ON v."id" = r."versionId"
    WHERE r."id" = ANY(ids) AND v."status" <> 'DRAFT'
  ) THEN
    RAISE EXCEPTION 'Configuration of a published regulatory version is immutable'
      USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "application_type_eligibility_rule_vehicle_classes_guard"
  BEFORE INSERT OR UPDATE OR DELETE ON "application_type_eligibility_rule_vehicle_classes"
  FOR EACH ROW EXECUTE FUNCTION "regulatory_rule_class_guard"();

-- =============================================================================
-- Seed: initial catalogue and version 1 of each type as DRAFT. Nothing is
-- published here: a platform admin reviews and publishes. These are product
-- requirements from planning, not verified legal determinations.
-- (Test support replays the block between the markers after TRUNCATE.)
-- =============================================================================
-- BEGIN REGULATORY SEED

INSERT INTO "licence_application_types" ("id", "code", "name", "description", "status", "sortOrder", "updatedAt") VALUES
  (gen_random_uuid(), 'FIRST_LIGHT_LICENCE', 'First Light Vehicle Licence', 'A first driving licence for light vehicle classes.', 'ACTIVE', 1, CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'EXTEND_LIGHT_CLASS', 'Add Light Vehicle Class', 'Adding a light vehicle class to an existing driving licence.', 'ACTIVE', 2, CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'FIRST_HEAVY_LICENCE', 'Upgrade from Light to Heavy Vehicle', 'A first heavy vehicle class for a holder of a light vehicle licence.', 'ACTIVE', 3, CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'EXTEND_HEAVY_CLASS', 'Add Heavy Vehicle Class', 'Adding a heavy vehicle class to a licence that already has heavy classes.', 'ACTIVE', 4, CURRENT_TIMESTAMP);

INSERT INTO "document_types" ("id", "code", "name", "description", "isActive", "sortOrder", "updatedAt") VALUES
  (gen_random_uuid(), 'IDENTITY_DOCUMENT', 'Identity document', 'Accepted NIC or passport evidence.', true, 1, CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'BIRTH_CERTIFICATE', 'Birth certificate', 'Original birth certificate where applicable.', true, 2, CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'MEDICAL_CERTIFICATE', 'Medical certificate', 'Applicable medical fitness certificate.', true, 3, CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'EXISTING_DRIVING_LICENCE', 'Existing driving licence', 'Current driving licence / evidence of existing classes.', true, 4, CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'PASSPORT_SIZE_PHOTOGRAPHS', 'Passport-size photographs', 'Physical photographs for offline processing.', true, 5, CURRENT_TIMESTAMP);

INSERT INTO "licence_application_type_versions" (
  "id", "applicationTypeId", "versionNumber", "status", "instructions",
  "collectsExistingLicence", "changeSummary", "regulatorySource",
  "verificationNotes", "updatedAt"
)
SELECT gen_random_uuid(), t."id", 1, 'DRAFT', x.instructions, x.collects,
  'Initial configuration from the licence application planning requirements.',
  'DMT new driving licence guidance: https://dmt.gov.lk/index.php?id=48&lang=en&option=com_content&view=article ; '
  || 'extension guidance: https://dmt.gov.lk/index.php?Itemid=167&id=51&lang=en&option=com_content&view=article ; '
  || 'vehicle classes: https://dmt.gov.lk/?Itemid=163&id=46&lang=en&option=com_content&view=article',
  x.notes, CURRENT_TIMESTAMP
FROM (VALUES
  ('FIRST_LIGHT_LICENCE', false,
   'First licence for light vehicle classes. Registration with the school can happen before the applicant meets the DMT age guidelines.',
   'Confirm the medical certificate validity reference date (six months before the DMT application or before the test?) before publishing.'),
  ('EXTEND_LIGHT_CLASS', true,
   'Record the applicant''s existing licence and the classes already held. The official written test is exempt; a practical test is still needed for each new class.',
   'Confirm the practical-test age (proposed 18) and the six-month medical recency for class extensions. The 3-month learner-permit rule refers to the permit for the new class.'),
  ('FIRST_HEAVY_LICENCE', true,
   'For holders of a light vehicle licence (B or B1). Record when the qualifying class was first obtained; a renewed card does not restart the holding period.',
   'Confirm whether particular heavy classes need further prerequisites; confirm the height mapping (C1/D1 147.32 cm, C/D 152.40 cm) and the medical reference date. CE and DE are not mapped.'),
  ('EXTEND_HEAVY_CLASS', true,
   'For licences that already include heavy classes. Staff confirm with the DMT whether the written test and learner permit apply to the requested combination.',
   'Heavy-to-heavy combinations, CE/DE pathways and their timing, age, height and permit requirements are unconfirmed: only review rules are configured.')
) AS x(type_code, collects, instructions, notes)
JOIN "licence_application_types" t ON t."code" = x.type_code;

INSERT INTO "application_type_vehicle_classes" ("versionId", "vehicleClassId")
SELECT v."id", c."id"
FROM (VALUES
  ('FIRST_LIGHT_LICENCE', 'A1'), ('FIRST_LIGHT_LICENCE', 'A'), ('FIRST_LIGHT_LICENCE', 'B1'), ('FIRST_LIGHT_LICENCE', 'B'),
  ('EXTEND_LIGHT_CLASS', 'A1'), ('EXTEND_LIGHT_CLASS', 'A'), ('EXTEND_LIGHT_CLASS', 'B1'), ('EXTEND_LIGHT_CLASS', 'B'),
  ('FIRST_HEAVY_LICENCE', 'C1'), ('FIRST_HEAVY_LICENCE', 'C'), ('FIRST_HEAVY_LICENCE', 'D1'), ('FIRST_HEAVY_LICENCE', 'D'),
  ('EXTEND_HEAVY_CLASS', 'C1'), ('EXTEND_HEAVY_CLASS', 'C'), ('EXTEND_HEAVY_CLASS', 'D1'), ('EXTEND_HEAVY_CLASS', 'D')
) AS x(type_code, class_code)
JOIN "licence_application_types" t ON t."code" = x.type_code
JOIN "licence_application_type_versions" v ON v."applicationTypeId" = t."id" AND v."versionNumber" = 1
JOIN "vehicle_classes" c ON c."code" = x.class_code;

INSERT INTO "application_type_document_requirements" (
  "id", "versionId", "documentTypeId", "isRequired", "label", "instructions", "sortOrder"
)
SELECT gen_random_uuid(), v."id", d."id", x.required, x.label, x.instructions, x.sort
FROM (
  SELECT t_code, doc, required, label, instructions, sort
  FROM (VALUES ('FIRST_LIGHT_LICENCE'), ('EXTEND_LIGHT_CLASS'), ('FIRST_HEAVY_LICENCE'), ('EXTEND_HEAVY_CLASS')) AS types(t_code)
  CROSS JOIN (VALUES
    ('IDENTITY_DOCUMENT', true, 'Identity document (NIC or passport)',
     'Original NIC or valid passport. Recording it here does not mean the DMT accepts that particular document.', 1),
    ('MEDICAL_CERTIFICATE', true, 'Medical certificate',
     'Medical fitness certificate (NTMI) within the validity period the DMT accepts.', 3),
    ('PASSPORT_SIZE_PHOTOGRAPHS', false, 'Passport-size photographs',
     'Offices processing offline: two black-and-white passport-size photographs with a white background. Offices with digital capture take the photograph.', 5)
  ) AS common(doc, required, label, instructions, sort)
  UNION ALL
  SELECT * FROM (VALUES
    ('FIRST_LIGHT_LICENCE', 'BIRTH_CERTIFICATE', true, 'Original birth certificate', NULL, 2),
    ('EXTEND_LIGHT_CLASS', 'BIRTH_CERTIFICATE', false, 'Original birth certificate', NULL, 2),
    ('EXTEND_LIGHT_CLASS', 'EXISTING_DRIVING_LICENCE', true, 'Existing driving licence', 'The current licence showing the classes already held.', 4),
    ('FIRST_HEAVY_LICENCE', 'EXISTING_DRIVING_LICENCE', true, 'Existing driving licence', 'The current licence showing the qualifying light class.', 4),
    ('EXTEND_HEAVY_CLASS', 'EXISTING_DRIVING_LICENCE', true, 'Existing driving licence', 'The current licence showing the heavy classes already held.', 4)
  ) AS specific(t_code, doc, required, label, instructions, sort)
) AS x
JOIN "licence_application_types" t ON t."code" = x.t_code
JOIN "licence_application_type_versions" v ON v."applicationTypeId" = t."id" AND v."versionNumber" = 1
JOIN "document_types" d ON d."code" = x.doc;

INSERT INTO "application_type_stage_requirements" (
  "id", "versionId", "stageType", "applicability", "instructions", "sortOrder"
)
SELECT gen_random_uuid(), v."id", x.stage::"ApplicationStageType", x.applicability::"StageApplicability", x.instructions, x.sort
FROM (VALUES
  ('FIRST_LIGHT_LICENCE', 'MEDICAL_ASSESSMENT', 'REQUIRED', NULL, 1),
  ('FIRST_LIGHT_LICENCE', 'THEORY_TRAINING', 'OPTIONAL', 'Written test training offered by the school.', 2),
  ('FIRST_LIGHT_LICENCE', 'WRITTEN_TEST', 'REQUIRED', NULL, 3),
  ('FIRST_LIGHT_LICENCE', 'LEARNER_PERMIT', 'REQUIRED', NULL, 4),
  ('FIRST_LIGHT_LICENCE', 'PRACTICAL_TRAINING', 'OPTIONAL', NULL, 5),
  ('FIRST_LIGHT_LICENCE', 'PRACTICAL_TEST', 'REQUIRED', NULL, 6),
  ('FIRST_LIGHT_LICENCE', 'LICENCE_ISSUANCE', 'REQUIRED', NULL, 7),

  ('EXTEND_LIGHT_CLASS', 'MEDICAL_ASSESSMENT', 'REQUIRED', NULL, 1),
  ('EXTEND_LIGHT_CLASS', 'THEORY_TRAINING', 'EXEMPT', 'Not needed by default: the official written test is exempt.', 2),
  ('EXTEND_LIGHT_CLASS', 'WRITTEN_TEST', 'EXEMPT', 'Officially exempt for licence holders adding a light class.', 3),
  ('EXTEND_LIGHT_CLASS', 'LEARNER_PERMIT', 'REQUIRED', 'A learner permit for the new class.', 4),
  ('EXTEND_LIGHT_CLASS', 'PRACTICAL_TRAINING', 'OPTIONAL', NULL, 5),
  ('EXTEND_LIGHT_CLASS', 'PRACTICAL_TEST', 'REQUIRED', 'A practical test for each new class.', 6),
  ('EXTEND_LIGHT_CLASS', 'LICENCE_ISSUANCE', 'REQUIRED', NULL, 7),

  ('FIRST_HEAVY_LICENCE', 'MEDICAL_ASSESSMENT', 'REQUIRED', NULL, 1),
  ('FIRST_HEAVY_LICENCE', 'THEORY_TRAINING', 'OPTIONAL', 'Written test training offered by the school.', 2),
  ('FIRST_HEAVY_LICENCE', 'WRITTEN_TEST', 'REQUIRED', NULL, 3),
  ('FIRST_HEAVY_LICENCE', 'LEARNER_PERMIT', 'REQUIRED', NULL, 4),
  ('FIRST_HEAVY_LICENCE', 'PRACTICAL_TRAINING', 'OPTIONAL', NULL, 5),
  ('FIRST_HEAVY_LICENCE', 'PRACTICAL_TEST', 'REQUIRED', NULL, 6),
  ('FIRST_HEAVY_LICENCE', 'LICENCE_ISSUANCE', 'REQUIRED', NULL, 7),

  ('EXTEND_HEAVY_CLASS', 'MEDICAL_ASSESSMENT', 'REQUIRED', NULL, 1),
  ('EXTEND_HEAVY_CLASS', 'THEORY_TRAINING', 'CONDITIONAL', 'Follows the written-test determination.', 2),
  ('EXTEND_HEAVY_CLASS', 'WRITTEN_TEST', 'CONDITIONAL', 'Confirm with the DMT whether the written test is required for the requested class combination, and record how it was confirmed.', 3),
  ('EXTEND_HEAVY_CLASS', 'LEARNER_PERMIT', 'CONDITIONAL', 'Confirm learner-permit applicability for the requested class with the DMT.', 4),
  ('EXTEND_HEAVY_CLASS', 'PRACTICAL_TRAINING', 'OPTIONAL', NULL, 5),
  ('EXTEND_HEAVY_CLASS', 'PRACTICAL_TEST', 'REQUIRED', 'Required for the new class, subject to confirmed entitlements.', 6),
  ('EXTEND_HEAVY_CLASS', 'LICENCE_ISSUANCE', 'REQUIRED', NULL, 7)
) AS x(type_code, stage, applicability, instructions, sort)
JOIN "licence_application_types" t ON t."code" = x.type_code
JOIN "licence_application_type_versions" v ON v."applicationTypeId" = t."id" AND v."versionNumber" = 1;

INSERT INTO "application_type_eligibility_rules" (
  "id", "versionId", "code", "title", "description", "ruleType", "parameters",
  "evaluationPoint", "requiresAcknowledgement", "sortOrder", "verificationNote"
)
SELECT gen_random_uuid(), v."id", x.code, x.title, x.description,
  x.rule_type::"EligibilityRuleType", x.parameters::jsonb,
  x.point::"EligibilityEvaluationPoint", x.ack, x.sort, x.note
FROM (VALUES
  -- First light-vehicle licence
  ('FIRST_LIGHT_LICENCE', 'AGE_WRITTEN_TEST', 'Minimum age 17 for the written test',
   'The applicant must be at least 17 to register with the DMT and sit the written test. School intake may happen earlier.',
   'MINIMUM_AGE', '{"years":17}', 'WRITTEN_TEST', true, 1, NULL),
  ('FIRST_LIGHT_LICENCE', 'AGE_PRACTICAL_TEST', 'Minimum age 18 for the practical test',
   'The applicant must be at least 18 on the practical test date.',
   'MINIMUM_AGE', '{"years":18}', 'PRACTICAL_TEST', true, 2, NULL),
  ('FIRST_LIGHT_LICENCE', 'PERMIT_HOLDING', 'Learner permit held for 3 months',
   'At least 3 calendar months between the learner permit issue date and the practical test.',
   'MINIMUM_PERMIT_HOLDING_PERIOD', '{"months":3}', 'PRACTICAL_TEST', true, 3, NULL),
  ('FIRST_LIGHT_LICENCE', 'PERMIT_VALIDITY', 'Learner permit valid for up to 18 months',
   'A learner permit may be issued for up to 18 months; the recorded expiry date is authoritative.',
   'MAXIMUM_PERMIT_VALIDITY', '{"months":18}', 'LEARNER_PERMIT', false, 4, NULL),
  ('FIRST_LIGHT_LICENCE', 'MEDICAL_RECENCY', 'Medical certificate within 6 months',
   'The medical certificate (NTMI) must have been obtained within the preceding six months.',
   'MAXIMUM_MEDICAL_CERTIFICATE_AGE', '{"months":6}', 'MEDICAL_ASSESSMENT', true, 5,
   'Reference date to confirm before publishing.'),

  -- Add light-vehicle class
  ('EXTEND_LIGHT_CLASS', 'EXISTING_LICENCE', 'Existing driving licence',
   'The applicant must already hold a driving licence.',
   'EXISTING_LICENCE_REQUIRED', '{}', 'REGISTRATION', true, 1, NULL),
  ('EXTEND_LIGHT_CLASS', 'PRACTICAL_TEST_FOR_NEW_CLASS', 'Practical test for the new class',
   'Existing driving experience does not exempt the applicant from the practical test for the newly requested class.',
   'INFORMATIONAL', '{}', 'REGISTRATION', true, 2, NULL),
  ('EXTEND_LIGHT_CLASS', 'AGE_PRACTICAL_TEST', 'Minimum age 18 for the practical test',
   'The applicant must be at least 18 on the practical test date.',
   'MINIMUM_AGE', '{"years":18}', 'PRACTICAL_TEST', true, 3, 'Proposed; confirm with DMT rules.'),
  ('EXTEND_LIGHT_CLASS', 'PERMIT_HOLDING', 'Learner permit for the new class held for 3 months',
   'At least 3 calendar months between the issue of the learner permit for the new class and the practical test.',
   'MINIMUM_PERMIT_HOLDING_PERIOD', '{"months":3}', 'PRACTICAL_TEST', true, 4, NULL),
  ('EXTEND_LIGHT_CLASS', 'PERMIT_VALIDITY', 'Learner permit valid for up to 18 months',
   'A learner permit may be issued for up to 18 months; the recorded expiry date is authoritative.',
   'MAXIMUM_PERMIT_VALIDITY', '{"months":18}', 'LEARNER_PERMIT', false, 5, NULL),
  ('EXTEND_LIGHT_CLASS', 'MEDICAL_RECENCY', 'Medical certificate within 6 months',
   'The medical certificate (NTMI) must have been obtained within the preceding six months.',
   'MAXIMUM_MEDICAL_CERTIFICATE_AGE', '{"months":6}', 'MEDICAL_ASSESSMENT', true, 6,
   'Proposed; confirm the requirement and reference date.'),

  -- Upgrade from light to heavy vehicle
  ('FIRST_HEAVY_LICENCE', 'EXISTING_LICENCE', 'Existing driving licence',
   'The applicant must already hold a driving licence.',
   'EXISTING_LICENCE_REQUIRED', '{}', 'REGISTRATION', true, 1, NULL),
  ('FIRST_HEAVY_LICENCE', 'QUALIFYING_LIGHT_CLASS', 'Qualifying light class B or B1',
   'The existing licence must include class B or B1.',
   'EXISTING_VEHICLE_CLASS_REQUIRED', '{"anyOfClassCodes":["B","B1"]}', 'REGISTRATION', true, 2,
   'Confirm whether particular heavy classes need further prerequisites.'),
  ('FIRST_HEAVY_LICENCE', 'LIGHT_HOLDING_24M', 'Qualifying light class held for 24 months',
   'The qualifying light class (B or B1) must have been held for at least 24 calendar months on the DMT application date, counted from when it was first obtained.',
   'MINIMUM_LICENCE_HOLDING_PERIOD', '{"months":24,"qualifyingClassCodes":["B","B1"]}', 'DMT_APPLICATION', true, 3, NULL),
  ('FIRST_HEAVY_LICENCE', 'AGE_WRITTEN_TEST', 'Minimum age 20 for the written test',
   'The applicant must be at least 20 on the written test date.',
   'MINIMUM_AGE', '{"years":20}', 'WRITTEN_TEST', true, 4, NULL),
  ('FIRST_HEAVY_LICENCE', 'AGE_PRACTICAL_TEST', 'Minimum age 21 for the practical test',
   'The applicant must be at least 21 on the practical test date.',
   'MINIMUM_AGE', '{"years":21}', 'PRACTICAL_TEST', true, 5, NULL),
  ('FIRST_HEAVY_LICENCE', 'PERMIT_HOLDING', 'Learner permit held for 3 months',
   'At least 3 calendar months between the learner permit issue date and the practical test.',
   'MINIMUM_PERMIT_HOLDING_PERIOD', '{"months":3}', 'PRACTICAL_TEST', true, 6, NULL),
  ('FIRST_HEAVY_LICENCE', 'PERMIT_VALIDITY', 'Learner permit valid for up to 18 months',
   'A learner permit may be issued for up to 18 months; the recorded expiry date is authoritative.',
   'MAXIMUM_PERMIT_VALIDITY', '{"months":18}', 'LEARNER_PERMIT', false, 7, NULL),
  ('FIRST_HEAVY_LICENCE', 'HEIGHT_C1_D1', 'Minimum height 4 ft 10 in (147.32 cm)',
   'Applicants for C1 or D1 should be at least 147.32 cm tall.',
   'MINIMUM_HEIGHT', '{"centimetres":147.32}', 'REGISTRATION', true, 8,
   'Class mapping to be reviewed against current DMT rules.'),
  ('FIRST_HEAVY_LICENCE', 'HEIGHT_C_D', 'Minimum height 5 ft (152.40 cm)',
   'Applicants for C or D should be at least 152.40 cm tall.',
   'MINIMUM_HEIGHT', '{"centimetres":152.4}', 'REGISTRATION', true, 9,
   'Class mapping to be reviewed against current DMT rules.'),
  ('FIRST_HEAVY_LICENCE', 'MEDICAL_RECENCY', 'Medical certificate within 6 months',
   'The medical certificate (NTMI) must have been obtained within the preceding six months.',
   'MAXIMUM_MEDICAL_CERTIFICATE_AGE', '{"months":6}', 'MEDICAL_ASSESSMENT', true, 10,
   'Reference date to confirm before publishing.'),

  -- Add heavy-vehicle class
  ('EXTEND_HEAVY_CLASS', 'EXISTING_LICENCE', 'Existing driving licence',
   'The applicant must already hold a driving licence with heavy classes.',
   'EXISTING_LICENCE_REQUIRED', '{}', 'REGISTRATION', true, 1, NULL),
  ('EXTEND_HEAVY_CLASS', 'REVIEW_CLASS_COMBINATION', 'Review the requested class combination',
   'Confirm the requested class against the existing entitlements with the DMT, including any qualification, timing, age, height, medical or permit requirement for this combination.',
   'INFORMATIONAL', '{}', 'REGISTRATION', true, 2,
   'No timing or physical rules are configured until combinations are confirmed.')
) AS x(type_code, code, title, description, rule_type, parameters, point, ack, sort, note)
JOIN "licence_application_types" t ON t."code" = x.type_code
JOIN "licence_application_type_versions" v ON v."applicationTypeId" = t."id" AND v."versionNumber" = 1;

INSERT INTO "application_type_eligibility_rule_vehicle_classes" ("ruleId", "vehicleClassId")
SELECT r."id", c."id"
FROM (VALUES
  ('HEIGHT_C1_D1', 'C1'), ('HEIGHT_C1_D1', 'D1'),
  ('HEIGHT_C_D', 'C'), ('HEIGHT_C_D', 'D')
) AS x(rule_code, class_code)
JOIN "licence_application_types" t ON t."code" = 'FIRST_HEAVY_LICENCE'
JOIN "licence_application_type_versions" v ON v."applicationTypeId" = t."id" AND v."versionNumber" = 1
JOIN "application_type_eligibility_rules" r ON r."versionId" = v."id" AND r."code" = x.rule_code
JOIN "vehicle_classes" c ON c."code" = x.class_code;

-- END REGULATORY SEED
