-- Internal colour labels on licence applications.
CREATE TYPE "ApplicationColorLabel" AS ENUM ('RED', 'GREEN', 'BLUE', 'PURPLE', 'YELLOW');

-- Metadata-only on PostgreSQL 11+ (constant default): no table rewrite.
ALTER TABLE "licence_applications"
  ADD COLUMN "labels" "ApplicationColorLabel"[] NOT NULL DEFAULT ARRAY[]::"ApplicationColorLabel"[];

-- The canonical form of a label set: distinct values in enum order. A
-- SQL-standard body is parsed now (names resolved and dependencies tracked),
-- so a pg_dump restore with an empty search_path still evaluates the CHECK.
CREATE FUNCTION application_color_labels_canonical(labels "ApplicationColorLabel"[])
RETURNS "ApplicationColorLabel"[]
LANGUAGE sql IMMUTABLE STRICT
BEGIN ATOMIC
  SELECT COALESCE(array_agg(DISTINCT l ORDER BY l), ARRAY[]::"ApplicationColorLabel"[])
  FROM unnest(labels) AS l;
END;

-- No duplicates, no NULL elements, always in enum order. Added NOT VALID and
-- validated separately, so the full scan doesn't hold an exclusive lock.
ALTER TABLE "licence_applications"
  ADD CONSTRAINT "licence_applications_labels_chk"
  CHECK (
    array_position("labels", NULL) IS NULL
    AND "labels" = application_color_labels_canonical("labels")
  ) NOT VALID;

ALTER TABLE "licence_applications"
  VALIDATE CONSTRAINT "licence_applications_labels_chk";
