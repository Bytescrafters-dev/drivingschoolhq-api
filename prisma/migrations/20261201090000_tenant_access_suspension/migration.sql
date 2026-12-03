-- Chunk 9A-0: tenant access enforcement. Platform admins can suspend a
-- school manually; a suspended school is read-only.

-- CreateEnum
CREATE TYPE "TenantSuspensionReason" AS ENUM ('PAYMENT_OVERDUE', 'MANUAL_ADMIN_SUSPENSION', 'SUBSCRIPTION_CANCELLED', 'COMPLIANCE', 'OTHER');

-- AlterTable
ALTER TABLE "tenant_access" ADD COLUMN     "suspensionNote" TEXT,
ADD COLUMN     "suspensionReason" "TenantSuspensionReason";

-- Any suspension recorded before reasons existed.
UPDATE "tenant_access" SET "suspensionReason" = 'OTHER' WHERE "status" = 'SUSPENDED';

-- A reason is recorded exactly while access is suspended; the note only with it.
ALTER TABLE "tenant_access" ADD CONSTRAINT "tenant_access_suspension"
  CHECK (
    ("status" = 'SUSPENDED') = ("suspensionReason" IS NOT NULL)
    AND ("suspensionNote" IS NULL OR "suspensionReason" IS NOT NULL)
    AND ("suspensionNote" IS NULL OR char_length("suspensionNote") BETWEEN 1 AND 500)
  );
