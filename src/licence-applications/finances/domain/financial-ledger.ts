import { AppError } from '../../../common/errors/app-error.js';
import { type Cents, formatLkr } from './money.js';

/**
 * The one calculator for an application's money position. Every read (summary,
 * history running totals) and every guard (payments, refunds, revisions,
 * reversals, closure) goes through it, so they can never disagree.
 *
 *   agreedPrice  = latest agreed package total
 *   receipts     = payments − reversed payments
 *   refunds      = refunds − reversed refunds
 *   waived       = waivers − reversed waivers
 *   netCollected = receipts − refunds
 *   netCharge    = agreedPrice − waived
 *   balance      = netCharge − netCollected   (> 0 due, < 0 credit)
 */

export type LedgerEntryType = 'PAYMENT' | 'REFUND' | 'WAIVER' | 'REVERSAL';

export interface PriceFact {
  sequence: number;
  revisionNumber: number;
  amount: Cents;
}

export interface LedgerFact {
  id: string;
  sequence: number;
  type: LedgerEntryType;
  amount: Cents;
  reversesEntryId: string | null;
}

export type Settlement =
  'UNINITIALIZED' | 'UNPAID' | 'PARTIALLY_PAID' | 'SETTLED' | 'CREDIT_DUE';

/** Running totals; build with `replay` or step with `applyPrice/applyEntry`. */
export interface FinancialPosition {
  originalPrice: Cents | null;
  agreedPrice: Cents | null;
  receipts: Cents;
  refunds: Cents;
  waived: Cents;
  /** Ledger entries seen so far (a reversal needs its original's type). */
  entries: Map<string, LedgerFact>;
  reversed: Set<string>;
}

export interface FinancialSummary {
  initialized: boolean;
  originalPrice: Cents | null;
  agreedPrice: Cents | null;
  receipts: Cents;
  refunds: Cents;
  netCollected: Cents;
  waived: Cents;
  netCharge: Cents;
  balance: Cents;
  outstanding: Cents;
  credit: Cents;
  settlement: Settlement;
  hasWaiver: boolean;
}

export function emptyPosition(): FinancialPosition {
  return {
    originalPrice: null,
    agreedPrice: null,
    receipts: 0,
    refunds: 0,
    waived: 0,
    entries: new Map(),
    reversed: new Set(),
  };
}

export function applyPrice(
  position: FinancialPosition,
  price: PriceFact,
): void {
  if (price.revisionNumber === 1) position.originalPrice = price.amount;
  position.agreedPrice = price.amount;
}

export function applyEntry(
  position: FinancialPosition,
  entry: LedgerFact,
): void {
  position.entries.set(entry.id, entry);
  if (entry.type === 'REVERSAL') {
    const original = position.entries.get(entry.reversesEntryId!);
    if (!original) throw new Error('Reversal of an unknown ledger entry');
    position.reversed.add(original.id);
    adjust(position, original.type, -original.amount);
    return;
  }
  adjust(position, entry.type, entry.amount);
}

function adjust(
  position: FinancialPosition,
  type: LedgerEntryType,
  amount: Cents,
): void {
  if (type === 'PAYMENT') position.receipts += amount;
  else if (type === 'REFUND') position.refunds += amount;
  else if (type === 'WAIVER') position.waived += amount;
}

/** Replays the facts in recording order (financial sequence). */
export function replay(
  prices: readonly PriceFact[],
  entries: readonly LedgerFact[],
): FinancialPosition {
  const position = emptyPosition();
  const events = [
    ...prices.map((p) => ({ sequence: p.sequence, price: p })),
    ...entries.map((e) => ({ sequence: e.sequence, entry: e })),
  ].sort((a, b) => a.sequence - b.sequence);
  for (const event of events) {
    if ('price' in event) applyPrice(position, event.price);
    else applyEntry(position, event.entry);
  }
  return position;
}

export function summarize(position: FinancialPosition): FinancialSummary {
  const netCollected = position.receipts - position.refunds;
  const initialized = position.agreedPrice !== null;
  const netCharge = (position.agreedPrice ?? 0) - position.waived;
  const balance = netCharge - netCollected;
  let settlement: Settlement;
  if (!initialized) settlement = 'UNINITIALIZED';
  else if (balance < 0) settlement = 'CREDIT_DUE';
  else if (balance === 0) settlement = 'SETTLED';
  else settlement = netCollected > 0 ? 'PARTIALLY_PAID' : 'UNPAID';
  return {
    initialized,
    originalPrice: position.originalPrice,
    agreedPrice: position.agreedPrice,
    receipts: position.receipts,
    refunds: position.refunds,
    netCollected,
    waived: position.waived,
    netCharge,
    balance,
    outstanding: Math.max(balance, 0),
    credit: Math.max(-balance, 0),
    settlement,
    hasWaiver: position.waived > 0,
  };
}

// -- settlement ---------------------------------------------------------------

/** Why an application cannot be closed yet (strict settlement, Chunk 16). */
export type SettlementBlocker =
  | 'APPLICATION_FINANCIAL_UNINITIALIZED_OR_INCONSISTENT'
  | 'APPLICATION_OUTSTANDING_BALANCE'
  | 'APPLICATION_REFUNDABLE_CREDIT_UNRESOLVED';

/**
 * New closures need nothing owed either way. A pre-pricing draft with no
 * money at all has nothing to settle; completion always needs a price.
 * An outstanding balance may still be waived inline by the closure itself.
 */
export function settlementBlockers(
  summary: FinancialSummary,
  options: { requirePrice: boolean },
): SettlementBlocker[] {
  if (!summary.initialized) {
    // Nothing held (a deposit refunded in full counts) and nothing waived.
    const untouched = summary.netCollected === 0 && summary.waived === 0;
    return untouched && !options.requirePrice
      ? []
      : ['APPLICATION_FINANCIAL_UNINITIALIZED_OR_INCONSISTENT'];
  }
  const blockers: SettlementBlocker[] = [];
  if (summary.outstanding > 0) blockers.push('APPLICATION_OUTSTANDING_BALANCE');
  if (summary.credit > 0) {
    blockers.push('APPLICATION_REFUNDABLE_CREDIT_UNRESOLVED');
  }
  return blockers;
}

// -- guards -----------------------------------------------------------------

export function assertPriceAgreed(summary: FinancialSummary): void {
  if (!summary.initialized) {
    throw new AppError(
      'CONFLICT',
      'APPLICATION_PACKAGE_PRICE_REQUIRED',
      'Record the agreed package price first',
    );
  }
}

/** No overpayments: a receipt may settle the balance, never exceed it. */
export function assertPaymentWithinOutstanding(
  summary: FinancialSummary,
  amount: Cents,
): void {
  assertPriceAgreed(summary);
  if (amount > summary.outstanding) {
    throw new AppError(
      'CONFLICT',
      'PAYMENT_EXCEEDS_OUTSTANDING',
      summary.outstanding === 0
        ? 'Nothing is outstanding on this application'
        : `The payment is more than the outstanding LKR ${formatLkr(summary.outstanding)}`,
      { outstanding: formatLkr(summary.outstanding) },
    );
  }
}

/** Refunds return credit only (never more than the customer is owed). */
export function assertRefundWithinCredit(
  summary: FinancialSummary,
  amount: Cents,
): void {
  if (amount > summary.credit) {
    throw new AppError(
      'CONFLICT',
      'REFUND_EXCEEDS_CREDIT',
      summary.credit === 0
        ? 'The customer has no credit to refund'
        : `The refund is more than the customer's credit of LKR ${formatLkr(summary.credit)}`,
      { credit: formatLkr(summary.credit) },
    );
  }
}

/** A waiver can't end up larger than the price it waived. */
export function assertPriceCoversWaived(
  summary: FinancialSummary,
  newPrice: Cents,
): void {
  if (newPrice < summary.waived) {
    throw new AppError(
      'CONFLICT',
      'PRICE_BELOW_WAIVED_AMOUNT',
      `The price can't be lower than the LKR ${formatLkr(summary.waived)} already waived; reverse the waiver first`,
      { waived: formatLkr(summary.waived) },
    );
  }
}

/**
 * A mistaken PAYMENT, REFUND or WAIVER can be reversed once. Reversing a
 * payment must not leave more refunded than received.
 */
export function assertReversible(
  position: FinancialPosition,
  entry: LedgerFact,
): void {
  if (entry.type === 'REVERSAL') {
    throw new AppError(
      'CONFLICT',
      'LEDGER_ENTRY_NOT_REVERSIBLE',
      'A reversal cannot itself be reversed; record a new entry instead',
    );
  }
  if (position.reversed.has(entry.id)) {
    throw new AppError(
      'CONFLICT',
      'LEDGER_ENTRY_ALREADY_REVERSED',
      'This entry has already been reversed',
    );
  }
  if (
    entry.type === 'PAYMENT' &&
    position.receipts - entry.amount < position.refunds
  ) {
    throw new AppError(
      'CONFLICT',
      'REVERSAL_WOULD_MAKE_COLLECTED_NEGATIVE',
      'More would be refunded than received; reverse the refund first',
    );
  }
}
