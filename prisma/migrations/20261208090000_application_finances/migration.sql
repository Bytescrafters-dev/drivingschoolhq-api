-- Application finances (Chunk 9C): package price revisions, the payment /
-- refund / waiver / reversal ledger, class amendments and financial closure.
-- All amounts are LKR.

-- CreateEnum
CREATE TYPE "PackagePriceReason" AS ENUM ('INITIAL', 'CLASS_AMENDMENT', 'DISCOUNT', 'CORRECTION', 'OTHER');

-- CreateEnum
CREATE TYPE "ApplicationLedgerEntryType" AS ENUM ('PAYMENT', 'REFUND', 'WAIVER', 'REVERSAL');

-- CreateEnum
CREATE TYPE "ApplicationPaymentMethod" AS ENUM ('CASH', 'BANK_TRANSFER', 'CARD', 'CHEQUE', 'OTHER');

-- CreateEnum
CREATE TYPE "ClassAmendmentAction" AS ENUM ('ADD', 'WITHDRAW');

-- CreateEnum
CREATE TYPE "FinancialClosureDisposition" AS ENUM ('NONE', 'KEEP_RECEIVABLE', 'WAIVE_OUTSTANDING', 'CREDIT_REFUND_PENDING');

-- AlterEnum (unused value renamed in place: no rows use it yet)
ALTER TYPE "ApplicationVehicleClassStatus" RENAME VALUE 'CANCELLED' TO 'WITHDRAWN';

-- AlterTable
ALTER TABLE "application_vehicle_classes" ADD COLUMN     "withdrawnAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "licence_applications" ADD COLUMN     "creationRequestId" UUID,
ADD COLUMN     "financialSequence" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "application_package_price_revisions" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "applicationId" UUID NOT NULL,
    "revisionNumber" INTEGER NOT NULL,
    "sequence" INTEGER NOT NULL,
    "previousAmount" DECIMAL(12,2),
    "agreedAmount" DECIMAL(12,2) NOT NULL,
    "reasonCode" "PackagePriceReason" NOT NULL,
    "notes" TEXT,
    "agreedByTenantUserId" UUID NOT NULL,
    "agreedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "application_package_price_revisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "application_ledger_entries" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "applicationId" UUID NOT NULL,
    "branchId" UUID NOT NULL,
    "sequence" INTEGER NOT NULL,
    "type" "ApplicationLedgerEntryType" NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "reversesEntryId" UUID,
    "method" "ApplicationPaymentMethod",
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "recordedByTenantUserId" UUID NOT NULL,
    "receiptNumber" TEXT,
    "referenceNumber" TEXT,
    "reason" TEXT,
    "notes" TEXT,
    "clientRequestId" UUID,

    CONSTRAINT "application_ledger_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "application_class_amendments" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "applicationId" UUID NOT NULL,
    "sequence" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "customerRequestNotes" TEXT,
    "priceRevisionId" UUID,
    "priceConfirmedUnchanged" BOOLEAN NOT NULL,
    "createdByTenantUserId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "application_class_amendments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "application_class_amendment_lines" (
    "tenantId" UUID NOT NULL,
    "applicationId" UUID NOT NULL,
    "amendmentId" UUID NOT NULL,
    "applicationVehicleClassId" UUID NOT NULL,
    "action" "ClassAmendmentAction" NOT NULL,

    CONSTRAINT "application_class_amendment_lines_pkey" PRIMARY KEY ("amendmentId","applicationVehicleClassId")
);

-- CreateTable
CREATE TABLE "application_financial_closures" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "applicationId" UUID NOT NULL,
    "sequence" INTEGER NOT NULL,
    "terminalStatus" "LicenceApplicationStatus" NOT NULL,
    "priceRevisionId" UUID,
    "agreedAmount" DECIMAL(12,2),
    "netCollected" DECIMAL(12,2) NOT NULL,
    "waivedBefore" DECIMAL(12,2) NOT NULL,
    "outstandingBefore" DECIMAL(12,2) NOT NULL,
    "creditBefore" DECIMAL(12,2) NOT NULL,
    "outstandingAfter" DECIMAL(12,2) NOT NULL,
    "creditAfter" DECIMAL(12,2) NOT NULL,
    "disposition" "FinancialClosureDisposition" NOT NULL,
    "waiverEntryId" UUID,
    "reason" TEXT,
    "closedByTenantUserId" UUID NOT NULL,
    "closedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "application_financial_closures_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "application_package_price_revisions_tenantId_agreedAt_idx" ON "application_package_price_revisions"("tenantId", "agreedAt");

-- CreateIndex
CREATE INDEX "application_package_price_revisions_tenantId_agreedByTenant_idx" ON "application_package_price_revisions"("tenantId", "agreedByTenantUserId");

-- CreateIndex
CREATE UNIQUE INDEX "application_package_price_revisions_applicationId_revisionN_key" ON "application_package_price_revisions"("applicationId", "revisionNumber");

-- CreateIndex
CREATE UNIQUE INDEX "application_package_price_revisions_applicationId_sequence_key" ON "application_package_price_revisions"("applicationId", "sequence");

-- CreateIndex
CREATE UNIQUE INDEX "application_package_price_revisions_tenantId_applicationId__key" ON "application_package_price_revisions"("tenantId", "applicationId", "id");

-- CreateIndex
CREATE INDEX "application_ledger_entries_tenantId_branchId_occurredAt_idx" ON "application_ledger_entries"("tenantId", "branchId", "occurredAt");

-- CreateIndex
CREATE INDEX "application_ledger_entries_tenantId_occurredAt_idx" ON "application_ledger_entries"("tenantId", "occurredAt");

-- CreateIndex
CREATE INDEX "application_ledger_entries_tenantId_recordedAt_idx" ON "application_ledger_entries"("tenantId", "recordedAt");

-- CreateIndex
CREATE INDEX "application_ledger_entries_tenantId_recordedByTenantUserId_idx" ON "application_ledger_entries"("tenantId", "recordedByTenantUserId");

-- CreateIndex
CREATE UNIQUE INDEX "application_ledger_entries_tenantId_applicationId_id_key" ON "application_ledger_entries"("tenantId", "applicationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "application_ledger_entries_tenantId_applicationId_reversesE_key" ON "application_ledger_entries"("tenantId", "applicationId", "reversesEntryId");

-- CreateIndex
CREATE UNIQUE INDEX "application_ledger_entries_applicationId_sequence_key" ON "application_ledger_entries"("applicationId", "sequence");

-- CreateIndex
CREATE UNIQUE INDEX "application_ledger_entries_tenantId_receiptNumber_key" ON "application_ledger_entries"("tenantId", "receiptNumber");

-- CreateIndex
CREATE UNIQUE INDEX "application_ledger_entries_tenantId_clientRequestId_key" ON "application_ledger_entries"("tenantId", "clientRequestId");

-- CreateIndex
CREATE INDEX "application_class_amendments_tenantId_createdByTenantUserId_idx" ON "application_class_amendments"("tenantId", "createdByTenantUserId");

-- CreateIndex
CREATE UNIQUE INDEX "application_class_amendments_tenantId_applicationId_id_key" ON "application_class_amendments"("tenantId", "applicationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "application_class_amendments_tenantId_applicationId_priceRe_key" ON "application_class_amendments"("tenantId", "applicationId", "priceRevisionId");

-- CreateIndex
CREATE UNIQUE INDEX "application_class_amendments_applicationId_sequence_key" ON "application_class_amendments"("applicationId", "sequence");

-- CreateIndex
CREATE INDEX "application_class_amendment_lines_tenantId_applicationId_ap_idx" ON "application_class_amendment_lines"("tenantId", "applicationId", "applicationVehicleClassId");

-- CreateIndex
CREATE INDEX "application_financial_closures_tenantId_closedAt_idx" ON "application_financial_closures"("tenantId", "closedAt");

-- CreateIndex
CREATE INDEX "application_financial_closures_tenantId_closedByTenantUserI_idx" ON "application_financial_closures"("tenantId", "closedByTenantUserId");

-- CreateIndex
CREATE UNIQUE INDEX "application_financial_closures_tenantId_applicationId_key" ON "application_financial_closures"("tenantId", "applicationId");

-- CreateIndex
CREATE UNIQUE INDEX "application_financial_closures_tenantId_applicationId_waive_key" ON "application_financial_closures"("tenantId", "applicationId", "waiverEntryId");

-- CreateIndex
CREATE UNIQUE INDEX "application_financial_closures_applicationId_sequence_key" ON "application_financial_closures"("applicationId", "sequence");

-- CreateIndex
CREATE UNIQUE INDEX "licence_applications_tenantId_creationRequestId_key" ON "licence_applications"("tenantId", "creationRequestId");

-- AddForeignKey
ALTER TABLE "application_package_price_revisions" ADD CONSTRAINT "application_package_price_revisions_tenantId_applicationId_fkey" FOREIGN KEY ("tenantId", "applicationId") REFERENCES "licence_applications"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_package_price_revisions" ADD CONSTRAINT "application_package_price_revisions_tenantId_agreedByTenan_fkey" FOREIGN KEY ("tenantId", "agreedByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_ledger_entries" ADD CONSTRAINT "application_ledger_entries_tenantId_applicationId_fkey" FOREIGN KEY ("tenantId", "applicationId") REFERENCES "licence_applications"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_ledger_entries" ADD CONSTRAINT "application_ledger_entries_tenantId_branchId_fkey" FOREIGN KEY ("tenantId", "branchId") REFERENCES "branches"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_ledger_entries" ADD CONSTRAINT "application_ledger_entries_tenantId_applicationId_reverses_fkey" FOREIGN KEY ("tenantId", "applicationId", "reversesEntryId") REFERENCES "application_ledger_entries"("tenantId", "applicationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_ledger_entries" ADD CONSTRAINT "application_ledger_entries_tenantId_recordedByTenantUserId_fkey" FOREIGN KEY ("tenantId", "recordedByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_class_amendments" ADD CONSTRAINT "application_class_amendments_tenantId_applicationId_fkey" FOREIGN KEY ("tenantId", "applicationId") REFERENCES "licence_applications"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_class_amendments" ADD CONSTRAINT "application_class_amendments_tenantId_applicationId_priceR_fkey" FOREIGN KEY ("tenantId", "applicationId", "priceRevisionId") REFERENCES "application_package_price_revisions"("tenantId", "applicationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_class_amendments" ADD CONSTRAINT "application_class_amendments_tenantId_createdByTenantUserI_fkey" FOREIGN KEY ("tenantId", "createdByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_class_amendment_lines" ADD CONSTRAINT "application_class_amendment_lines_amendment_fkey" FOREIGN KEY ("tenantId", "applicationId", "amendmentId") REFERENCES "application_class_amendments"("tenantId", "applicationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_class_amendment_lines" ADD CONSTRAINT "application_class_amendment_lines_class_fkey" FOREIGN KEY ("tenantId", "applicationId", "applicationVehicleClassId") REFERENCES "application_vehicle_classes"("tenantId", "applicationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_financial_closures" ADD CONSTRAINT "application_financial_closures_tenantId_applicationId_fkey" FOREIGN KEY ("tenantId", "applicationId") REFERENCES "licence_applications"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_financial_closures" ADD CONSTRAINT "application_financial_closures_tenantId_applicationId_pric_fkey" FOREIGN KEY ("tenantId", "applicationId", "priceRevisionId") REFERENCES "application_package_price_revisions"("tenantId", "applicationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_financial_closures" ADD CONSTRAINT "application_financial_closures_tenantId_applicationId_waiv_fkey" FOREIGN KEY ("tenantId", "applicationId", "waiverEntryId") REFERENCES "application_ledger_entries"("tenantId", "applicationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_financial_closures" ADD CONSTRAINT "application_financial_closures_tenantId_closedByTenantUser_fkey" FOREIGN KEY ("tenantId", "closedByTenantUserId") REFERENCES "tenant_users"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- =============================================================================
-- Hand-written constraints
-- =============================================================================

ALTER TABLE "licence_applications" ADD CONSTRAINT "licence_applications_financial_sequence_chk"
  CHECK ("financialSequence" >= 0);

ALTER TABLE "application_vehicle_classes" ADD CONSTRAINT "application_vehicle_classes_withdrawal_chk"
  CHECK (("status" = 'WITHDRAWN') = ("withdrawnAt" IS NOT NULL));

ALTER TABLE "application_package_price_revisions" ADD CONSTRAINT "application_package_price_revisions_values_chk" CHECK (
  "agreedAmount" >= 0
  AND "revisionNumber" >= 1
  AND "sequence" >= 1
  AND ("reasonCode" = 'INITIAL') = ("revisionNumber" = 1)
  AND ("revisionNumber" = 1) = ("previousAmount" IS NULL)
  AND ("previousAmount" IS NULL OR "previousAmount" >= 0)
  AND ("notes" IS NULL OR char_length("notes") BETWEEN 1 AND 1000)
  -- A free package must say why.
  AND ("agreedAmount" > 0 OR "notes" IS NOT NULL)
);

ALTER TABLE "application_ledger_entries" ADD CONSTRAINT "application_ledger_entries_values_chk" CHECK (
  "amount" > 0
  AND "sequence" >= 1
  AND ("type" = 'REVERSAL') = ("reversesEntryId" IS NOT NULL)
  AND ("reversesEntryId" IS NULL OR "reversesEntryId" <> "id")
  AND ("type" IN ('PAYMENT', 'REFUND')) = ("method" IS NOT NULL)
  AND ("type" = 'PAYMENT') = ("receiptNumber" IS NOT NULL)
  AND ("receiptNumber" IS NULL OR "receiptNumber" ~ '^RCPT-[0-9]{6,}$')
  AND ("type" = 'PAYMENT' OR "reason" IS NOT NULL)
  AND ("reason" IS NULL OR char_length("reason") BETWEEN 1 AND 500)
  AND ("notes" IS NULL OR char_length("notes") BETWEEN 1 AND 1000)
  AND ("referenceNumber" IS NULL OR char_length("referenceNumber") BETWEEN 1 AND 100)
);

ALTER TABLE "application_class_amendments" ADD CONSTRAINT "application_class_amendments_values_chk" CHECK (
  "sequence" >= 1
  -- Exactly one price confirmation: a linked revision or "unchanged".
  AND ("priceRevisionId" IS NULL) = "priceConfirmedUnchanged"
  AND char_length("reason") BETWEEN 1 AND 500
  AND ("customerRequestNotes" IS NULL OR char_length("customerRequestNotes") BETWEEN 1 AND 1000)
);

ALTER TABLE "application_financial_closures" ADD CONSTRAINT "application_financial_closures_values_chk" CHECK (
  "sequence" >= 1
  AND "terminalStatus" IN ('COMPLETED', 'REJECTED', 'CANCELLED', 'ABANDONED')
  AND ("priceRevisionId" IS NULL) = ("agreedAmount" IS NULL)
  AND ("agreedAmount" IS NULL OR "agreedAmount" >= 0)
  AND "netCollected" >= 0 AND "waivedBefore" >= 0
  AND "outstandingBefore" >= 0 AND "creditBefore" >= 0
  AND "outstandingAfter" >= 0 AND "creditAfter" >= 0
  AND ("disposition" = 'NONE' OR "reason" IS NOT NULL)
  AND ("reason" IS NULL OR char_length("reason") BETWEEN 1 AND 500)
  AND ("disposition" = 'WAIVE_OUTSTANDING') = ("waiverEntryId" IS NOT NULL)
);

-- Financial history is append-only: corrections are new rows.
CREATE FUNCTION application_finance_prevent_modification() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% is append-only (% rejected)', TG_TABLE_NAME, TG_OP;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "application_package_price_revisions_append_only"
  BEFORE UPDATE OR DELETE ON "application_package_price_revisions"
  FOR EACH ROW EXECUTE FUNCTION application_finance_prevent_modification();
CREATE TRIGGER "application_ledger_entries_append_only"
  BEFORE UPDATE OR DELETE ON "application_ledger_entries"
  FOR EACH ROW EXECUTE FUNCTION application_finance_prevent_modification();
CREATE TRIGGER "application_class_amendments_append_only"
  BEFORE UPDATE OR DELETE ON "application_class_amendments"
  FOR EACH ROW EXECUTE FUNCTION application_finance_prevent_modification();
CREATE TRIGGER "application_class_amendment_lines_append_only"
  BEFORE UPDATE OR DELETE ON "application_class_amendment_lines"
  FOR EACH ROW EXECUTE FUNCTION application_finance_prevent_modification();
CREATE TRIGGER "application_financial_closures_append_only"
  BEFORE UPDATE OR DELETE ON "application_financial_closures"
  FOR EACH ROW EXECUTE FUNCTION application_finance_prevent_modification();

-- A reversal cancels exactly one PAYMENT, REFUND or WAIVER for its full
-- amount (the unique index allows one reversal per entry).
CREATE FUNCTION application_ledger_reversal_guard() RETURNS trigger AS $$
DECLARE
  original RECORD;
BEGIN
  IF NEW."type" <> 'REVERSAL' THEN
    RETURN NEW;
  END IF;
  SELECT "type", "amount" INTO original
    FROM "application_ledger_entries" WHERE "id" = NEW."reversesEntryId";
  IF original."type" = 'REVERSAL' THEN
    RAISE EXCEPTION 'a reversal cannot be reversed';
  END IF;
  IF original."amount" <> NEW."amount" THEN
    RAISE EXCEPTION 'a reversal must match the original amount';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "application_ledger_entries_reversal_guard"
  BEFORE INSERT ON "application_ledger_entries"
  FOR EACH ROW EXECUTE FUNCTION application_ledger_reversal_guard();
