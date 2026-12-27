import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../common/clock/clock.js';
import { AppError } from '../../common/errors/app-error.js';
import type { RequestMeta } from '../../common/http/request-meta.js';
import {
  type ApplicationPaymentMethod,
  FinancialClosureDisposition,
  type LicenceApplicationStatus,
  PackagePriceReason,
} from '../../generated/prisma/enums.js';
import { TransactionManager } from '../../prisma/transaction-manager.js';
import { TenantAuditAction } from '../../tenant/audit/common/tenant-audit-action.js';
import type { AuthenticatedTenantUser } from '../../tenant/auth/interfaces/authenticated-tenant-user.js';
import { TenantPermission } from '../../tenant/permissions/tenant-permission.js';
import {
  TENANT_SEQUENCE_REPOSITORY,
  TenantSequenceKey,
  type TenantSequenceRepository,
} from '../../tenant/sequences/interfaces/tenant-sequence.repository.js';
import {
  ApplicationAccess,
  assertStatus,
  assertTenantPermission,
} from '../applications/application-access.service.js';
import {
  type LockedApplication,
  OPEN_STATUSES,
} from '../applications/interfaces/licence-application.repository.js';
import {
  assertPaymentWithinOutstanding,
  assertPriceAgreed,
  assertPriceCoversWaived,
  assertRefundWithinCredit,
  assertReversible,
  type FinancialPosition,
  type FinancialSummary,
  settlementBlockers,
  replay,
  summarize,
} from './domain/financial-ledger.js';
import {
  type Cents,
  formatLkr,
  parseLkr,
  parsePositiveLkr,
} from './domain/money.js';
import {
  APPLICATION_FINANCE_REPOSITORY,
  type ApplicationFinanceRepository,
  type FinancialHistoryData,
  type LedgerEntryView,
} from './interfaces/application-finance.repository.js';

/** Client clocks run a little fast; "now" allows this much. */
const CLOCK_SKEW_MS = 5 * 60_000;

export interface PackagePriceInput {
  amount: string;
  notes?: string | null;
}

export interface PaymentInput {
  amount: string;
  method: ApplicationPaymentMethod;
  /** ISO date-time; defaults to now. */
  receivedAt?: string;
  referenceNumber?: string | null;
  notes?: string | null;
}

export interface RequestedPaymentInput extends PaymentInput {
  requestId: string;
}

export interface RefundInput {
  requestId: string;
  amount: string;
  method: ApplicationPaymentMethod;
  refundedAt?: string;
  reason: string;
  referenceNumber?: string | null;
  notes?: string | null;
}

export interface ReversalInput {
  requestId: string;
  reason: string;
}

export type PriceRevisionReason = 'DISCOUNT' | 'CORRECTION' | 'OTHER';

export interface PriceRevisionInput {
  expectedFinancialSequence: number;
  amount: string;
  reasonCode: PriceRevisionReason;
  notes: string;
}

/** The financial part of a close request (names as in the API). */
export interface ClosureInput {
  expectedFinancialSequence?: number;
  financialDisposition?: FinancialClosureDisposition;
  financialReason?: string | null;
}

/** Validated step-2 money input, ready to record with the new draft. */
export interface PreparedOpening {
  price: Cents;
  notes: string | null;
  advance: PreparedPayment | null;
}

interface PreparedPayment {
  amount: Cents;
  method: ApplicationPaymentMethod;
  occurredAt: Date;
  referenceNumber: string | null;
  notes: string | null;
}

export interface FinancialView {
  summary: FinancialSummary;
  financialSequence: number;
}

export interface FinancialResult extends FinancialView {
  entry?: LedgerEntryView;
}

/**
 * An application's money (customer ↔ school, LKR), Chunk 9C. Invariants:
 * - the agreed package price is a history of totals (revision 1 = initial);
 *   payments, refunds, waivers and reversals are separate ledger entries;
 *   nothing is edited or deleted (corrections are new rows);
 * - every change runs under the application row lock and takes the next
 *   financial sequence, so concurrent changes serialise and stale requests
 *   are detected;
 * - no overpayments; refunds return credit only; one calculator for all.
 *
 * Lock order: application → receipt counter.
 */
@Injectable()
export class ApplicationFinancesService {
  constructor(
    @Inject(APPLICATION_FINANCE_REPOSITORY)
    private readonly finances: ApplicationFinanceRepository,
    private readonly access: ApplicationAccess,
    @Inject(TENANT_SEQUENCE_REPOSITORY)
    private readonly sequences: TenantSequenceRepository,
    private readonly tx: TransactionManager,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  // -- reads ----------------------------------------------------------------

  async summary(
    actor: AuthenticatedTenantUser,
    id: string,
  ): Promise<FinancialView> {
    const application = await this.access.readable(actor, id);
    return this.viewOf(
      actor.tenantId,
      application.id,
      application.financialSequence,
    );
  }

  /** For an application the caller already checked access to. */
  async viewOf(
    tenantId: string,
    applicationId: string,
    financialSequence: number,
  ): Promise<FinancialView> {
    return {
      summary: summarize(await this.position(tenantId, applicationId)),
      financialSequence,
    };
  }

  /** The advance recorded by a create request, if any. */
  async openingPayment(
    tenantId: string,
    applicationId: string,
    requestId: string,
  ): Promise<LedgerEntryView | null> {
    const entry = await this.finances.findEntryByRequest(tenantId, requestId);
    if (!entry || entry.applicationId !== applicationId) return null;
    return this.finances.findEntry(tenantId, applicationId, entry.id);
  }

  async history(
    actor: AuthenticatedTenantUser,
    id: string,
  ): Promise<{ view: FinancialView; history: FinancialHistoryData }> {
    const application = await this.access.readable(actor, id);
    const history = await this.finances.history(actor.tenantId, id);
    return {
      view: await this.viewOf(
        actor.tenantId,
        id,
        application.financialSequence,
      ),
      history,
    };
  }

  // -- draft creation and closure (inside the caller's transaction) --------

  /** Validates step-2 money input before the create transaction starts. */
  prepareOpening(
    actor: AuthenticatedTenantUser,
    price: PackagePriceInput | undefined,
    advance: PaymentInput | null | undefined,
  ): PreparedOpening {
    if (!price) {
      throw new AppError(
        'BAD_REQUEST',
        'APPLICATION_PACKAGE_PRICE_REQUIRED',
        'Enter the agreed package price',
      );
    }
    const amount = parseLkr(price.amount);
    const notes = text(price.notes);
    assertZeroPriceExplained(amount, notes);
    let prepared: PreparedPayment | null = null;
    if (advance) {
      assertTenantPermission(
        actor,
        TenantPermission.APPLICATION_PAYMENTS_RECORD,
        'You cannot record payments',
      );
      prepared = this.preparePayment(advance);
      if (prepared.amount > amount) {
        throw new AppError(
          'CONFLICT',
          'PAYMENT_EXCEEDS_OUTSTANDING',
          'The advance is more than the agreed package price',
          { outstanding: formatLkr(amount) },
        );
      }
    }
    return { price: amount, notes, advance: prepared };
  }

  /**
   * Revision 1 of the price and the optional advance, with the new draft.
   * The advance is keyed by the create request id, so a retried create can
   * return it (openingPayment).
   */
  async recordOpening(
    actor: AuthenticatedTenantUser,
    application: { id: string; branchId: string },
    opening: PreparedOpening,
    requestId: string,
    meta: RequestMeta,
  ): Promise<void> {
    await this.agreeInitialPrice(
      actor,
      application,
      opening.price,
      opening.notes,
      meta,
    );
    if (opening.advance) {
      await this.addPayment(
        actor,
        application,
        opening.advance,
        requestId,
        meta,
      );
    }
  }

  /**
   * The money position when an application closes (every terminal path).
   * Strict settlement (Chunk 16): nothing may stay owed either way. An
   * outstanding balance can only be waived inline (WAIVE_OUTSTANDING with a
   * reason, APPLICATION_BALANCE_WAIVE and the reviewed financial sequence);
   * credit must first be refunded. Older closures that kept a receivable or a
   * pending refund stay as they were. Closing never records a fictional
   * payment.
   */
  async recordClosure(
    actor: AuthenticatedTenantUser,
    application: LockedApplication,
    terminalStatus: LicenceApplicationStatus,
    input: ClosureInput,
    meta: RequestMeta,
    options: { licenceIssuanceId?: string | null; requirePrice?: boolean } = {},
  ): Promise<void> {
    if (
      input.expectedFinancialSequence !== undefined &&
      input.expectedFinancialSequence !== application.financialSequence
    ) {
      throw closureStale(application.financialSequence);
    }
    const position = await this.position(actor.tenantId, application.id);
    const before = summarize(position);
    // Only a draft may close without a price (activated cases need one).
    const blockers = settlementBlockers(before, {
      requirePrice:
        (options.requirePrice ?? false) || application.status !== 'DRAFT',
    });
    if (
      blockers.includes('APPLICATION_FINANCIAL_UNINITIALIZED_OR_INCONSISTENT')
    ) {
      throw new AppError(
        'CONFLICT',
        'APPLICATION_FINANCIAL_UNINITIALIZED_OR_INCONSISTENT',
        'Record the agreed package price before closing the application',
      );
    }
    if (before.credit > 0) {
      throw new AppError(
        'CONFLICT',
        'APPLICATION_REFUNDABLE_CREDIT_UNRESOLVED',
        `The customer has LKR ${formatLkr(before.credit)} credit: record the refund first`,
        { credit: formatLkr(before.credit) },
      );
    }
    const owing = before.outstanding > 0;
    let disposition: FinancialClosureDisposition =
      FinancialClosureDisposition.NONE;
    let reason: string | null = null;
    if (owing) {
      if (
        input.financialDisposition !==
        FinancialClosureDisposition.WAIVE_OUTSTANDING
      ) {
        throw new AppError(
          'CONFLICT',
          'APPLICATION_OUTSTANDING_BALANCE',
          `LKR ${formatLkr(before.outstanding)} is outstanding: collect it or waive it`,
          {
            outstanding: formatLkr(before.outstanding),
            allowed: [FinancialClosureDisposition.WAIVE_OUTSTANDING],
          },
        );
      }
      // A waiver is bound to the balance the user reviewed.
      if (input.expectedFinancialSequence === undefined) {
        throw closureStale(application.financialSequence);
      }
      reason = text(input.financialReason);
      if (!reason) {
        throw new AppError(
          'BAD_REQUEST',
          'APPLICATION_FINANCIAL_CLOSURE_REASON_REQUIRED',
          'Give a reason for waiving the balance',
        );
      }
      disposition = FinancialClosureDisposition.WAIVE_OUTSTANDING;
    } else if (
      input.financialDisposition &&
      input.financialDisposition !== FinancialClosureDisposition.NONE
    ) {
      throw new AppError(
        'BAD_REQUEST',
        'APPLICATION_FINANCIAL_DISPOSITION_NOT_APPLICABLE',
        'Nothing is outstanding or owed back on this application',
      );
    }

    let waiverEntryId: string | null = null;
    if (disposition === FinancialClosureDisposition.WAIVE_OUTSTANDING) {
      assertTenantPermission(
        actor,
        TenantPermission.APPLICATION_BALANCE_WAIVE,
        'You cannot waive balances',
      );
      waiverEntryId = await this.finances.createLedgerEntry({
        tenantId: actor.tenantId,
        applicationId: application.id,
        branchId: application.branchId,
        sequence: await this.nextSequence(actor, application.id),
        type: 'WAIVER',
        amount: before.outstanding,
        occurredAt: this.clock.now(),
        recordedByTenantUserId: actor.id,
        reason: reason!,
      });
      await this.access.record(
        actor,
        application.branchId,
        application.id,
        meta,
        {
          action: TenantAuditAction.LICENCE_APPLICATION_BALANCE_WAIVED,
          metadata: {
            entryId: waiverEntryId,
            amount: formatLkr(before.outstanding),
            reason,
            sensitive: true,
          },
        },
      );
    }
    const revisions = await this.finances.priceRevisions(
      actor.tenantId,
      application.id,
    );
    const current = revisions.at(-1) ?? null;
    await this.finances.createClosure({
      tenantId: actor.tenantId,
      applicationId: application.id,
      sequence: await this.nextSequence(actor, application.id),
      terminalStatus,
      priceRevisionId: current?.id ?? null,
      agreedAmount: current?.amount ?? null,
      netCollected: before.netCollected,
      waivedBefore: before.waived,
      outstandingBefore: before.outstanding,
      creditBefore: before.credit,
      outstandingAfter: waiverEntryId ? 0 : before.outstanding,
      creditAfter: before.credit,
      disposition,
      waiverEntryId,
      reason,
      licenceIssuanceId: options.licenceIssuanceId ?? null,
      closedByTenantUserId: actor.id,
    });
    await this.access.record(
      actor,
      application.branchId,
      application.id,
      meta,
      {
        action:
          TenantAuditAction.LICENCE_APPLICATION_FINANCIAL_CLOSURE_RECORDED,
        metadata: {
          terminalStatus,
          disposition,
          outstanding: formatLkr(before.outstanding),
          credit: formatLkr(before.credit),
          reason,
        },
      },
    );
  }

  // -- price ----------------------------------------------------------------

  /**
   * The first agreed price for a draft created before pricing existed
   * (route: APPLICATION_PRICE_REVISE).
   */
  async initializePrice(
    actor: AuthenticatedTenantUser,
    id: string,
    input: PackagePriceInput,
    meta: RequestMeta,
  ): Promise<FinancialResult> {
    const amount = parseLkr(input.amount);
    const notes = text(input.notes);
    assertZeroPriceExplained(amount, notes);
    return this.tx.run(async () => {
      const application = await this.access.lockWritable(actor, id);
      assertStatus(application, OPEN_STATUSES);
      const revisions = await this.finances.priceRevisions(actor.tenantId, id);
      if (revisions.length > 0) {
        throw new AppError(
          'CONFLICT',
          'APPLICATION_PACKAGE_PRICE_ALREADY_AGREED',
          'A package price is already recorded; revise it instead',
        );
      }
      await this.agreeInitialPrice(actor, application, amount, notes, meta);
      return this.resultOf(actor.tenantId, id);
    });
  }

  /** A price-only change (discount, correction…). Never a cash event. */
  async revisePrice(
    actor: AuthenticatedTenantUser,
    id: string,
    input: PriceRevisionInput,
    meta: RequestMeta,
  ): Promise<FinancialResult> {
    const amount = parseLkr(input.amount);
    const notes = requiredReason(input.notes, 'Explain the price change');
    return this.tx.run(async () => {
      const application = await this.access.lockWritable(actor, id);
      assertStatus(application, OPEN_STATUSES);
      assertFresh(application, input.expectedFinancialSequence);
      await this.recordPriceChange(
        actor,
        application,
        amount,
        input.reasonCode,
        notes,
        meta,
      );
      return this.resultOf(actor.tenantId, id);
    });
  }

  /**
   * Records a new agreed total for an open application (price-only revisions
   * and class amendments). Returns the revision id. Caller holds the lock.
   */
  async recordPriceChange(
    actor: AuthenticatedTenantUser,
    application: LockedApplication,
    amount: Cents,
    reasonCode: PackagePriceReason,
    notes: string | null,
    meta: RequestMeta,
    link: {
      writtenTestAttemptId?: string;
      learnerPermitId?: string;
      practicalTestAttemptId?: string;
    } = {},
  ): Promise<string> {
    const position = await this.position(actor.tenantId, application.id);
    const summary = summarize(position);
    assertPriceAgreed(summary);
    if (amount === summary.agreedPrice) {
      throw new AppError(
        'BAD_REQUEST',
        'PRICE_UNCHANGED',
        'The new price is the same as the current one',
      );
    }
    assertPriceCoversWaived(summary, amount);
    assertZeroPriceExplained(amount, notes);
    const revisions = await this.finances.priceRevisions(
      actor.tenantId,
      application.id,
    );
    const revisionId = await this.finances.createPriceRevision({
      tenantId: actor.tenantId,
      applicationId: application.id,
      sequence: await this.nextSequence(actor, application.id),
      revisionNumber: revisions.length + 1,
      previousAmount: summary.agreedPrice,
      agreedAmount: amount,
      reasonCode,
      notes,
      agreedByTenantUserId: actor.id,
      writtenTestAttemptId: link.writtenTestAttemptId ?? null,
      learnerPermitId: link.learnerPermitId ?? null,
      practicalTestAttemptId: link.practicalTestAttemptId ?? null,
    });
    await this.access.record(
      actor,
      application.branchId,
      application.id,
      meta,
      {
        action: TenantAuditAction.LICENCE_APPLICATION_PACKAGE_PRICE_REVISED,
        metadata: {
          revisionId,
          from: formatLkr(summary.agreedPrice!),
          to: formatLkr(amount),
          reasonCode,
          notes,
          sensitive: amount < summary.agreedPrice!,
        },
      },
    );
    return revisionId;
  }

  // -- ledger ---------------------------------------------------------------

  /**
   * A payment received. Allowed while open and after closure (collecting a
   * kept receivable), never above the outstanding amount. A retry with the
   * same request id returns the original entry.
   */
  async recordPayment(
    actor: AuthenticatedTenantUser,
    id: string,
    input: RequestedPaymentInput,
    meta: RequestMeta,
  ): Promise<FinancialResult> {
    const payment = this.preparePayment(input);
    return this.tx.run(async () => {
      const application = await this.access.lockWritable(actor, id);
      const replayed = await this.replayed(actor, id, input.requestId, {
        type: 'PAYMENT',
        amount: payment.amount,
      });
      if (replayed) return this.resultOf(actor.tenantId, id, replayed);
      const summary = summarize(await this.position(actor.tenantId, id));
      assertPaymentWithinOutstanding(summary, payment.amount);
      const entryId = await this.addPayment(
        actor,
        application,
        payment,
        input.requestId,
        meta,
      );
      return this.resultOf(actor.tenantId, id, entryId);
    });
  }

  /** Money returned to the customer: never more than their credit. */
  async recordRefund(
    actor: AuthenticatedTenantUser,
    id: string,
    input: RefundInput,
    meta: RequestMeta,
  ): Promise<FinancialResult> {
    const amount = parsePositiveLkr(input.amount);
    const occurredAt = this.pastOrNow(
      input.refundedAt,
      'REFUND_DATE_IN_FUTURE',
    );
    const reason = requiredReason(input.reason, 'Give a reason for the refund');
    return this.tx.run(async () => {
      const application = await this.access.lockWritable(actor, id);
      const replayed = await this.replayed(actor, id, input.requestId, {
        type: 'REFUND',
        amount,
      });
      if (replayed) return this.resultOf(actor.tenantId, id, replayed);
      const summary = summarize(await this.position(actor.tenantId, id));
      assertRefundWithinCredit(summary, amount);
      const entryId = await this.finances.createLedgerEntry({
        tenantId: actor.tenantId,
        applicationId: id,
        branchId: application.branchId,
        sequence: await this.nextSequence(actor, id),
        type: 'REFUND',
        amount,
        method: input.method,
        occurredAt,
        recordedByTenantUserId: actor.id,
        referenceNumber: text(input.referenceNumber),
        reason,
        notes: text(input.notes),
        clientRequestId: input.requestId,
      });
      await this.access.record(actor, application.branchId, id, meta, {
        action: TenantAuditAction.LICENCE_APPLICATION_REFUND_RECORDED,
        metadata: {
          entryId,
          amount: formatLkr(amount),
          method: input.method,
          reason,
          sensitive: true,
        },
      });
      return this.resultOf(actor.tenantId, id, entryId);
    });
  }

  /**
   * Cancels a mistaken PAYMENT, REFUND or WAIVER (once, for its full amount).
   * A correction, not a refund: the original stays in the history.
   */
  async reverseEntry(
    actor: AuthenticatedTenantUser,
    id: string,
    entryId: string,
    input: ReversalInput,
    meta: RequestMeta,
  ): Promise<FinancialResult> {
    const reason = requiredReason(
      input.reason,
      'Give a reason for the reversal',
    );
    return this.tx.run(async () => {
      const application = await this.access.lockWritable(actor, id);
      const position = await this.position(actor.tenantId, id);
      const original = position.entries.get(entryId);
      if (!original) {
        throw new AppError(
          'NOT_FOUND',
          'LEDGER_ENTRY_NOT_FOUND',
          'Ledger entry not found',
        );
      }
      const replayed = await this.replayed(actor, id, input.requestId, {
        type: 'REVERSAL',
        amount: original.amount,
        reversesEntryId: original.id,
      });
      if (replayed) return this.resultOf(actor.tenantId, id, replayed);
      assertReversible(position, original);
      if (original.type === 'WAIVER') {
        // Un-waiving reopens a closed case's receivable: same authority
        // as waiving it.
        assertTenantPermission(
          actor,
          TenantPermission.APPLICATION_BALANCE_WAIVE,
          'You cannot reverse a waiver',
        );
      }
      const reversalId = await this.finances.createLedgerEntry({
        tenantId: actor.tenantId,
        applicationId: id,
        branchId: application.branchId,
        sequence: await this.nextSequence(actor, id),
        type: 'REVERSAL',
        amount: original.amount,
        reversesEntryId: original.id,
        occurredAt: this.clock.now(),
        recordedByTenantUserId: actor.id,
        reason,
        clientRequestId: input.requestId,
      });
      await this.access.record(actor, application.branchId, id, meta, {
        action: TenantAuditAction.LICENCE_APPLICATION_LEDGER_ENTRY_REVERSED,
        metadata: {
          entryId: reversalId,
          reversedEntryId: original.id,
          reversedType: original.type,
          amount: formatLkr(original.amount),
          reason,
          sensitive: true,
        },
      });
      return this.resultOf(actor.tenantId, id, reversalId);
    });
  }

  // -- helpers --------------------------------------------------------------

  /** Takes the next financial sequence (bumps the stale-check token). */
  nextSequence(
    actor: AuthenticatedTenantUser,
    applicationId: string,
  ): Promise<number> {
    return this.finances.nextSequence(actor.tenantId, applicationId);
  }

  async position(
    tenantId: string,
    applicationId: string,
  ): Promise<FinancialPosition> {
    const revisions = await this.finances.priceRevisions(
      tenantId,
      applicationId,
    );
    const entries = await this.finances.ledgerEntries(tenantId, applicationId);
    return replay(revisions, entries);
  }

  private async agreeInitialPrice(
    actor: AuthenticatedTenantUser,
    application: { id: string; branchId: string },
    amount: Cents,
    notes: string | null,
    meta: RequestMeta,
  ): Promise<void> {
    const revisionId = await this.finances.createPriceRevision({
      tenantId: actor.tenantId,
      applicationId: application.id,
      sequence: await this.nextSequence(actor, application.id),
      revisionNumber: 1,
      previousAmount: null,
      agreedAmount: amount,
      reasonCode: PackagePriceReason.INITIAL,
      notes,
      agreedByTenantUserId: actor.id,
    });
    await this.access.record(
      actor,
      application.branchId,
      application.id,
      meta,
      {
        action: TenantAuditAction.LICENCE_APPLICATION_PACKAGE_PRICE_AGREED,
        metadata: { revisionId, amount: formatLkr(amount), notes },
      },
    );
  }

  private async addPayment(
    actor: AuthenticatedTenantUser,
    application: { id: string; branchId: string },
    payment: PreparedPayment,
    clientRequestId: string | null,
    meta: RequestMeta,
  ): Promise<string> {
    const receiptNumber = formatReceiptNumber(
      await this.sequences.next(
        actor.tenantId,
        TenantSequenceKey.APPLICATION_RECEIPT,
      ),
    );
    const entryId = await this.finances.createLedgerEntry({
      tenantId: actor.tenantId,
      applicationId: application.id,
      branchId: application.branchId,
      sequence: await this.nextSequence(actor, application.id),
      type: 'PAYMENT',
      amount: payment.amount,
      method: payment.method,
      occurredAt: payment.occurredAt,
      recordedByTenantUserId: actor.id,
      receiptNumber,
      referenceNumber: payment.referenceNumber,
      notes: payment.notes,
      ...(clientRequestId ? { clientRequestId } : {}),
    });
    await this.access.record(
      actor,
      application.branchId,
      application.id,
      meta,
      {
        action: TenantAuditAction.LICENCE_APPLICATION_PAYMENT_RECORDED,
        metadata: {
          entryId,
          receiptNumber,
          amount: formatLkr(payment.amount),
          method: payment.method,
        },
      },
    );
    return entryId;
  }

  /**
   * A request id seen before: the same command returns its entry; anything
   * else is a misuse of the id.
   */
  private async replayed(
    actor: AuthenticatedTenantUser,
    applicationId: string,
    requestId: string,
    expected: { type: string; amount: Cents; reversesEntryId?: string },
  ): Promise<string | null> {
    const previous = await this.finances.findEntryByRequest(
      actor.tenantId,
      requestId,
    );
    if (!previous) return null;
    if (
      previous.applicationId !== applicationId ||
      previous.type !== expected.type ||
      previous.amount !== expected.amount ||
      (expected.reversesEntryId !== undefined &&
        previous.reversesEntryId !== expected.reversesEntryId)
    ) {
      throw new AppError(
        'CONFLICT',
        'REQUEST_ID_REUSED',
        'This request id was already used for a different request',
      );
    }
    return previous.id;
  }

  private preparePayment(input: PaymentInput): PreparedPayment {
    return {
      amount: parsePositiveLkr(input.amount),
      method: input.method,
      occurredAt: this.pastOrNow(input.receivedAt, 'PAYMENT_DATE_IN_FUTURE'),
      referenceNumber: text(input.referenceNumber),
      notes: text(input.notes),
    };
  }

  private pastOrNow(value: string | undefined, code: string): Date {
    const now = this.clock.now();
    if (value === undefined) return now;
    const at = new Date(value);
    if (Number.isNaN(at.getTime())) {
      throw new AppError(
        'BAD_REQUEST',
        'INVALID_DATE',
        `Invalid date: ${value}`,
      );
    }
    if (at.getTime() > now.getTime() + CLOCK_SKEW_MS) {
      throw new AppError(
        'BAD_REQUEST',
        code,
        'The date cannot be in the future',
      );
    }
    return at;
  }

  private async resultOf(
    tenantId: string,
    applicationId: string,
    entryId?: string,
  ): Promise<FinancialResult> {
    const position = await this.position(tenantId, applicationId);
    const financialSequence = await this.finances.currentSequence(
      tenantId,
      applicationId,
    );
    return {
      summary: summarize(position),
      financialSequence,
      ...(entryId
        ? {
            entry: (await this.finances.findEntry(
              tenantId,
              applicationId,
              entryId,
            ))!,
          }
        : {}),
    };
  }
}

export function formatReceiptNumber(sequence: number): string {
  return `RCPT-${String(sequence).padStart(6, '0')}`;
}

/** Trimmed text; blank means none. */
function text(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

function requiredReason(value: string | null | undefined, message: string) {
  const reason = text(value);
  if (!reason) throw new AppError('BAD_REQUEST', 'REASON_REQUIRED', message);
  return reason;
}

/** A free package must say why. */
function assertZeroPriceExplained(amount: Cents, notes: string | null): void {
  if (amount === 0 && !notes) {
    throw new AppError(
      'BAD_REQUEST',
      'PACKAGE_NOTES_REQUIRED_FOR_ZERO_PRICE',
      'Explain why the package is free',
    );
  }
}

export function assertFresh(
  application: LockedApplication,
  expected: number,
): void {
  if (application.financialSequence !== expected) {
    throw new AppError(
      'CONFLICT',
      'APPLICATION_PRICE_REVISION_CONFLICT',
      'The application finances changed since you loaded them; review and try again',
      { financialSequence: application.financialSequence },
    );
  }
}

function closureStale(financialSequence: number): AppError {
  return new AppError(
    'CONFLICT',
    'APPLICATION_FINANCIAL_CLOSURE_STALE',
    'Review the current balance before closing the application',
    { financialSequence },
  );
}
