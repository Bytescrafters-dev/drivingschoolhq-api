-- DMT lodgement barcode: issued by the DMT when the application is lodged.
ALTER TABLE "licence_applications" ADD COLUMN "dmtBarcode" TEXT;

-- Digits only, 6–20 long; a barcode is only issued with a lodged date.
ALTER TABLE "licence_applications"
  ADD CONSTRAINT "licence_applications_dmt_barcode_chk"
  CHECK ("dmtBarcode" IS NULL OR "dmtBarcode" ~ '^[0-9]{6,20}$'),
  ADD CONSTRAINT "licence_applications_dmt_barcode_date_chk"
  CHECK ("dmtBarcode" IS NULL OR "dmtApplicationDate" IS NOT NULL);

-- One application per barcode within a tenant (closed applications included).
CREATE UNIQUE INDEX "licence_applications_tenant_dmt_barcode_key"
  ON "licence_applications" ("tenantId", "dmtBarcode")
  WHERE "dmtBarcode" IS NOT NULL;
