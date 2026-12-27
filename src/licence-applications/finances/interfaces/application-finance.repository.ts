import type {
  ApplicationLedgerEntryType,
  ApplicationPaymentMethod,
  ClassAmendmentAction,
  FinancialClosureDisposition,
  LicenceApplicationStatus,
  PackagePriceReason,
} from '../../../generated/prisma/enums.js';
import type { PersonRef } from '../../applications/interfaces/licence-application.repository.js';
import type { Cents } from '../domain/money.js';

export const APPLICATION_FINANCE_REPOSITORY = Symbol(
  'APPLICATION_FINANCE_REPOSITORY',
);

/** Lean rows for the calculator (single-table, transaction-safe). */
export interface PriceRevisionRow {
  id: string;
  sequence: number;
  revisionNumber: number;
  amount: Cents;
}

export interface LedgerEntryRow {
  id: string;
  applicationId: string;
  sequence: number;
  type: ApplicationLedgerEntryType;
  amount: Cents;
  reversesEntryId: string | null;
}

export interface NewPriceRevision {
  tenantId: string;
  applicationId: string;
  sequence: number;
  revisionNumber: number;
  previousAmount: Cents | null;
  agreedAmount: Cents;
  reasonCode: PackagePriceReason;
  notes: string | null;
  agreedByTenantUserId: string;
  /** Re-examination fees: the failed written test they follow. */
  writtenTestAttemptId?: string | null;
  /** Learner permit fees: the subsequent permit they are for. */
  learnerPermitId?: string | null;
  /** Practical test re-examination fees: the failed practical test. */
  practicalTestAttemptId?: string | null;
}

export interface NewLedgerEntry {
  tenantId: string;
  applicationId: string;
  branchId: string;
  sequence: number;
  type: ApplicationLedgerEntryType;
  amount: Cents;
  reversesEntryId?: string;
  method?: ApplicationPaymentMethod;
  occurredAt: Date;
  recordedByTenantUserId: string;
  receiptNumber?: string;
  referenceNumber?: string | null;
  reason?: string;
  notes?: string | null;
  clientRequestId?: string;
}

export interface NewClassAmendment {
  tenantId: string;
  applicationId: string;
  sequence: number;
  reason: string;
  customerRequestNotes: string | null;
  priceRevisionId: string | null;
  createdByTenantUserId: string;
  lines: { applicationVehicleClassId: string; action: ClassAmendmentAction }[];
}

export interface NewFinancialClosure {
  tenantId: string;
  applicationId: string;
  sequence: number;
  terminalStatus: LicenceApplicationStatus;
  priceRevisionId: string | null;
  agreedAmount: Cents | null;
  netCollected: Cents;
  waivedBefore: Cents;
  outstandingBefore: Cents;
  creditBefore: Cents;
  outstandingAfter: Cents;
  creditAfter: Cents;
  disposition: FinancialClosureDisposition;
  waiverEntryId: string | null;
  reason: string | null;
  /** COMPLETED only: the issuance evidence it closed on. */
  licenceIssuanceId: string | null;
  closedByTenantUserId: string;
}

/** A recorded ledger entry as shown to staff. */
export interface LedgerEntryView {
  id: string;
  sequence: number;
  type: ApplicationLedgerEntryType;
  amount: Cents;
  reversesEntryId: string | null;
  method: ApplicationPaymentMethod | null;
  occurredAt: Date;
  recordedAt: Date;
  recordedBy: PersonRef;
  receiptNumber: string | null;
  referenceNumber: string | null;
  reason: string | null;
  notes: string | null;
}

/** Everything the financial history shows, one query per table. */
export interface FinancialHistoryData {
  revisions: {
    id: string;
    sequence: number;
    revisionNumber: number;
    previousAmount: Cents | null;
    agreedAmount: Cents;
    reasonCode: PackagePriceReason;
    notes: string | null;
    /** Re-examination fees: the failed written test. */
    writtenTestAttemptId: string | null;
    /** Learner permit fees: the permit. */
    learnerPermitId: string | null;
    /** Practical test re-examination fees: the failed practical test. */
    practicalTestAttemptId: string | null;
    agreedBy: PersonRef;
    agreedAt: Date;
  }[];
  entries: LedgerEntryView[];
  amendments: {
    id: string;
    sequence: number;
    reason: string;
    customerRequestNotes: string | null;
    priceRevisionId: string | null;
    priceConfirmedUnchanged: boolean;
    createdBy: PersonRef;
    createdAt: Date;
    lines: {
      action: ClassAmendmentAction;
      vehicleClass: { id: string; code: string; name: string };
    }[];
  }[];
  closure: {
    id: string;
    sequence: number;
    terminalStatus: LicenceApplicationStatus;
    agreedAmount: Cents | null;
    netCollected: Cents;
    waivedBefore: Cents;
    outstandingBefore: Cents;
    creditBefore: Cents;
    outstandingAfter: Cents;
    creditAfter: Cents;
    disposition: FinancialClosureDisposition;
    waiverEntryId: string | null;
    reason: string | null;
    closedBy: PersonRef;
    closedAt: Date;
  } | null;
}

/**
 * Package prices, the money ledger, class amendments and closures of an
 * application. Append-only (database triggers): nothing here is updated or
 * deleted. Writes run under the application row lock; callers check access.
 */
export interface ApplicationFinanceRepository {
  /** financialSequence + 1 on the (locked) application; returns it. */
  nextSequence(tenantId: string, applicationId: string): Promise<number>;
  /** The application's current financial sequence (lean). */
  currentSequence(tenantId: string, applicationId: string): Promise<number>;
  priceRevisions(
    tenantId: string,
    applicationId: string,
  ): Promise<PriceRevisionRow[]>;
  ledgerEntries(
    tenantId: string,
    applicationId: string,
  ): Promise<LedgerEntryRow[]>;
  /** The ledger entry a client request id recorded, in any application. */
  findEntryByRequest(
    tenantId: string,
    clientRequestId: string,
  ): Promise<LedgerEntryRow | null>;
  findEntry(
    tenantId: string,
    applicationId: string,
    id: string,
  ): Promise<LedgerEntryView | null>;
  /**
   * WRITTEN_TEST_FEE_ALREADY_RECORDED / LEARNER_PERMIT_FEE_ALREADY_RECORDED
   * when the attempt / permit already has a fee.
   */
  createPriceRevision(input: NewPriceRevision): Promise<string>;
  /** The learner permit fee revision of a permit (lean). */
  permitFeeRevisionFor(
    tenantId: string,
    permitId: string,
  ): Promise<{ id: string } | null>;
  /** The re-examination fee revision of a written test attempt (lean). */
  feeRevisionFor(
    tenantId: string,
    attemptId: string,
  ): Promise<{
    id: string;
    agreedAmount: Cents;
    previousAmount: Cents | null;
  } | null>;
  /** The re-examination fee revision of a practical test attempt (lean). */
  practicalFeeRevisionFor(
    tenantId: string,
    attemptId: string,
  ): Promise<{ id: string } | null>;
  /** Throws REQUEST_ID_REUSED when the client request id is taken. */
  createLedgerEntry(input: NewLedgerEntry): Promise<string>;
  createClassAmendment(input: NewClassAmendment): Promise<string>;
  /**
   * When each requested class was last added by an amendment (classes on
   * the application from the start have none). Lean, transaction-safe.
   */
  classAdditions(
    tenantId: string,
    applicationId: string,
  ): Promise<Map<string, Date>>;
  createClosure(input: NewFinancialClosure): Promise<void>;
  /** Several queries: call outside transactions. */
  history(
    tenantId: string,
    applicationId: string,
  ): Promise<FinancialHistoryData>;
}
