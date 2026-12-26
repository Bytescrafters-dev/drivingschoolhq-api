import type {
  FinancialResult,
  FinancialView,
} from './application-finances.service.js';
import {
  applyEntry,
  applyPrice,
  emptyPosition,
  type FinancialSummary,
  summarize,
} from './domain/financial-ledger.js';
import { type Cents, formatLkr } from './domain/money.js';
import type {
  FinancialHistoryData,
  LedgerEntryView,
} from './interfaces/application-finance.repository.js';

const lkr = (cents: Cents | null) => (cents === null ? null : formatLkr(cents));

/** Amounts are LKR decimal strings ("25000.00"); never compute with floats. */
export function toFinancialSummaryResponse(
  summary: FinancialSummary,
  financialSequence: number,
) {
  return {
    currency: 'LKR' as const,
    /** Send back as expectedFinancialSequence on price/class/close changes. */
    financialSequence,
    settlement: summary.settlement,
    originalPrice: lkr(summary.originalPrice),
    agreedPrice: lkr(summary.agreedPrice),
    receipts: lkr(summary.receipts),
    refunds: lkr(summary.refunds),
    netCollected: lkr(summary.netCollected),
    waived: lkr(summary.waived),
    outstanding: lkr(summary.outstanding),
    credit: lkr(summary.credit),
    hasWaiver: summary.hasWaiver,
  };
}

export function toFinancialViewResponse(view: FinancialView) {
  return toFinancialSummaryResponse(view.summary, view.financialSequence);
}

export function toLedgerEntryResponse(entry: LedgerEntryView) {
  const { amount, sequence: _sequence, ...rest } = entry;
  return { ...rest, amount: formatLkr(amount) };
}

export function toFinancialResultResponse(result: FinancialResult) {
  return {
    financialSummary: toFinancialViewResponse(result),
    ...(result.entry ? { entry: toLedgerEntryResponse(result.entry) } : {}),
  };
}

/** Changes that lower what the school receives: flagged for manager review. */
const SENSITIVE_ENTRY_TYPES = new Set(['REFUND', 'WAIVER', 'REVERSAL']);

/**
 * Every financial event in recording order, each with the money position
 * right after it (the same calculator as the summary). Amendments and their
 * price revision are linked both ways.
 */
export function toFinancialHistoryResponse(
  view: FinancialView,
  data: FinancialHistoryData,
) {
  const amendmentOfRevision = new Map(
    data.amendments
      .filter((a) => a.priceRevisionId)
      .map((a) => [a.priceRevisionId!, a.id]),
  );
  type Item = { sequence: number; apply?: () => void; body: object };
  const position = emptyPosition();
  const items: Item[] = [
    ...data.revisions.map((r) => ({
      sequence: r.sequence,
      apply: () =>
        applyPrice(position, {
          sequence: r.sequence,
          revisionNumber: r.revisionNumber,
          amount: r.agreedAmount,
        }),
      body: {
        kind:
          r.revisionNumber === 1
            ? ('PRICE_AGREED' as const)
            : ('PRICE_REVISED' as const),
        id: r.id,
        revisionNumber: r.revisionNumber,
        reasonCode: r.reasonCode,
        writtenTestAttemptId: r.writtenTestAttemptId,
        learnerPermitId: r.learnerPermitId,
        practicalTestAttemptId: r.practicalTestAttemptId,
        previousAmount: lkr(r.previousAmount),
        agreedAmount: lkr(r.agreedAmount),
        change:
          r.previousAmount === null
            ? null
            : lkr(r.agreedAmount - r.previousAmount),
        notes: r.notes,
        classAmendmentId: amendmentOfRevision.get(r.id) ?? null,
        actor: r.agreedBy,
        occurredAt: r.agreedAt,
        recordedAt: r.agreedAt,
        sensitive:
          r.previousAmount !== null && r.agreedAmount < r.previousAmount,
      },
    })),
    ...data.entries.map((e) => ({
      sequence: e.sequence,
      apply: () =>
        applyEntry(position, {
          id: e.id,
          sequence: e.sequence,
          type: e.type,
          amount: e.amount,
          reversesEntryId: e.reversesEntryId,
        }),
      body: {
        kind: e.type,
        ...toLedgerEntryResponse(e),
        actor: e.recordedBy,
        sensitive: SENSITIVE_ENTRY_TYPES.has(e.type),
      },
    })),
    ...data.amendments.map((a) => ({
      sequence: a.sequence,
      body: {
        kind: 'CLASS_AMENDMENT' as const,
        id: a.id,
        added: a.lines
          .filter((l) => l.action === 'ADD')
          .map((l) => l.vehicleClass),
        withdrawn: a.lines
          .filter((l) => l.action === 'WITHDRAW')
          .map((l) => l.vehicleClass),
        reason: a.reason,
        customerRequestNotes: a.customerRequestNotes,
        priceRevisionId: a.priceRevisionId,
        priceConfirmedUnchanged: a.priceConfirmedUnchanged,
        actor: a.createdBy,
        occurredAt: a.createdAt,
        recordedAt: a.createdAt,
        sensitive: false,
      },
    })),
    ...(data.closure
      ? [
          {
            sequence: data.closure.sequence,
            body: {
              kind: 'CLOSURE' as const,
              id: data.closure.id,
              terminalStatus: data.closure.terminalStatus,
              disposition: data.closure.disposition,
              reason: data.closure.reason,
              agreedAmount: lkr(data.closure.agreedAmount),
              netCollected: lkr(data.closure.netCollected),
              outstandingBefore: lkr(data.closure.outstandingBefore),
              creditBefore: lkr(data.closure.creditBefore),
              outstandingAfter: lkr(data.closure.outstandingAfter),
              creditAfter: lkr(data.closure.creditAfter),
              waiverEntryId: data.closure.waiverEntryId,
              actor: data.closure.closedBy,
              occurredAt: data.closure.closedAt,
              recordedAt: data.closure.closedAt,
              sensitive: false,
            },
          },
        ]
      : []),
  ].sort((a, b) => a.sequence - b.sequence);

  return {
    financialSummary: toFinancialViewResponse(view),
    items: items.map((item) => {
      item.apply?.();
      const after = summarize(position);
      return {
        sequence: item.sequence,
        ...item.body,
        after: {
          agreedPrice: lkr(after.agreedPrice),
          netCollected: lkr(after.netCollected),
          waived: lkr(after.waived),
          outstanding: lkr(after.outstanding),
          credit: lkr(after.credit),
        },
      };
    }),
  };
}
