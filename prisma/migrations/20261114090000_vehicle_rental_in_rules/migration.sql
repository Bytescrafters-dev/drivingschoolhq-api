-- Chunk 8c-3b: rental-in rules. CHECK constraints only (no table changes).

-- Odometer readings are required at handover and return for every booking type.
ALTER TABLE "branch_vehicle_accesses" DROP CONSTRAINT "branch_vehicle_accesses_type_columns";

-- INTERNAL_LOAN: lender branch, other than the borrower; no provider or pricing.
-- RENTAL_IN: provider and rate (FREE costs nothing); no lender branch.
ALTER TABLE "branch_vehicle_accesses" ADD CONSTRAINT "branch_vehicle_accesses_type_columns"
  CHECK (
    (
      "accessType" = 'INTERNAL_LOAN'
      AND "lenderBranchId" IS NOT NULL AND "lenderBranchId" <> "branchId"
      AND "provider" IS NULL AND "providerContact" IS NULL AND "rateType" IS NULL
      AND "rateAmount" IS NULL AND "estimatedAmount" IS NULL AND "finalAmount" IS NULL
    )
    OR (
      "accessType" = 'RENTAL_IN'
      AND "lenderBranchId" IS NULL
      AND "provider" IS NOT NULL AND "rateType" IS NOT NULL AND "rateAmount" IS NOT NULL
      AND ("rateType" <> 'FREE' OR "rateAmount" = 0)
    )
  );

ALTER TABLE "branch_vehicle_accesses" ADD CONSTRAINT "branch_vehicle_accesses_event_odometer"
  CHECK (
    ("handedOverAt" IS NULL OR "handoverOdometerKm" IS NOT NULL)
    AND ("returnedAt" IS NULL OR "returnOdometerKm" IS NOT NULL)
  );

-- The final amount is set on return, and every completed rental-in has one.
ALTER TABLE "branch_vehicle_accesses" ADD CONSTRAINT "branch_vehicle_accesses_final_amount"
  CHECK (
    ("finalAmount" IS NULL OR "status" = 'COMPLETED')
    AND ("accessType" <> 'RENTAL_IN' OR "status" <> 'COMPLETED' OR "finalAmount" IS NOT NULL)
  );
