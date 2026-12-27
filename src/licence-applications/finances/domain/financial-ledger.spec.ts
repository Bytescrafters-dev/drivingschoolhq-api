import { expectAppError } from '../../../../test/support/fakes.js';
import {
  assertPaymentWithinOutstanding,
  assertPriceCoversWaived,
  assertRefundWithinCredit,
  assertReversible,
  type LedgerFact,
  type PriceFact,
  replay,
  settlementBlockers,
  summarize,
} from './financial-ledger.js';
import { formatLkr, parseLkr, parsePositiveLkr } from './money.js';

const rejects = (fn: () => unknown, code: string) =>
  expectAppError(Promise.resolve().then(fn), code);

/** Builds facts in order: price(25000), pay(15000), refund(…), … */
function facts(
  ...steps: (
    | ['price', string]
    | ['pay' | 'refund' | 'waive', string, string?]
    | ['reverse', string, string]
  )[]
) {
  const prices: PriceFact[] = [];
  const entries: LedgerFact[] = [];
  steps.forEach((step, i) => {
    const sequence = i + 1;
    if (step[0] === 'price') {
      prices.push({
        sequence,
        revisionNumber: prices.length + 1,
        amount: parseLkr(step[1]),
      });
    } else if (step[0] === 'reverse') {
      const original = entries.find((e) => e.id === step[2])!;
      entries.push({
        id: step[1],
        sequence,
        type: 'REVERSAL',
        amount: original.amount,
        reversesEntryId: original.id,
      });
    } else {
      const type = { pay: 'PAYMENT', refund: 'REFUND', waive: 'WAIVER' }[
        step[0]
      ] as LedgerFact['type'];
      entries.push({
        id: step[2] ?? `e${sequence}`,
        sequence,
        type,
        amount: parseLkr(step[1]),
        reversesEntryId: null,
      });
    }
  });
  return { prices, entries };
}

const summary = (f: ReturnType<typeof facts>) =>
  summarize(replay(f.prices, f.entries));

const lkr = (s: ReturnType<typeof summarize>) => ({
  agreedPrice: s.agreedPrice === null ? null : formatLkr(s.agreedPrice),
  netCollected: formatLkr(s.netCollected),
  outstanding: formatLkr(s.outstanding),
  credit: formatLkr(s.credit),
  settlement: s.settlement,
});

describe('money', () => {
  it('parses and formats exact LKR amounts', () => {
    expect(parseLkr('25000')).toBe(2_500_000);
    expect(parseLkr('0.1')).toBe(10);
    expect(parseLkr('9999999999.99')).toBe(999_999_999_999);
    expect(formatLkr(2_500_050)).toBe('25000.50');
    expect(formatLkr(-5)).toBe('-0.05');
    // 0.1 + 0.2 stays exact in cents.
    expect(formatLkr(parseLkr('0.1') + parseLkr('0.2'))).toBe('0.30');
  });

  it('rejects bad precision, negatives and zero where a positive amount is needed', async () => {
    await rejects(() => parseLkr('1.234'), 'INVALID_AMOUNT');
    await rejects(() => parseLkr('-5'), 'INVALID_AMOUNT');
    await rejects(() => parseLkr('1e3'), 'INVALID_AMOUNT');
    await rejects(() => parsePositiveLkr('0.00'), 'INVALID_PAYMENT_AMOUNT');
  });
});

describe('financial summary', () => {
  it('is UNINITIALIZED with no agreed price', () => {
    expect(summary(facts()).settlement).toBe('UNINITIALIZED');
  });

  it('follows the brief: advance, withdrawal with a lower price, instalment, late settlement', () => {
    expect(lkr(summary(facts(['price', '25000'])))).toEqual({
      agreedPrice: '25000.00',
      netCollected: '0.00',
      outstanding: '25000.00',
      credit: '0.00',
      settlement: 'UNPAID',
    });
    const steps = facts(
      ['price', '25000'],
      ['pay', '15000'],
      ['price', '20000'],
      ['pay', '2000'],
    );
    expect(lkr(summary(steps))).toMatchObject({
      outstanding: '3000.00',
      netCollected: '17000.00',
      settlement: 'PARTIALLY_PAID',
    });
    const settled = facts(
      ['price', '25000'],
      ['pay', '15000'],
      ['price', '20000'],
      ['pay', '2000'],
      ['pay', '3000'],
    );
    expect(summary(settled)).toMatchObject({
      originalPrice: parseLkr('25000'),
      balance: 0,
      settlement: 'SETTLED',
    });
  });

  it('turns a price cut below the amount paid into credit, which a refund settles', () => {
    const credit = facts(
      ['price', '25000'],
      ['pay', '25000'],
      ['price', '20000'],
    );
    expect(lkr(summary(credit))).toMatchObject({
      credit: '5000.00',
      settlement: 'CREDIT_DUE',
    });
    const refunded = facts(
      ['price', '25000'],
      ['pay', '25000'],
      ['price', '20000'],
      ['refund', '5000'],
    );
    expect(lkr(summary(refunded))).toMatchObject({
      netCollected: '20000.00',
      credit: '0.00',
      settlement: 'SETTLED',
    });
    // A later price increase creates a new balance; old receipts unchanged.
    const raised = facts(
      ['price', '25000'],
      ['pay', '25000'],
      ['price', '20000'],
      ['refund', '5000'],
      ['price', '30000'],
    );
    expect(lkr(summary(raised)).outstanding).toBe('10000.00');
  });

  it('treats a zero price as settled and a waiver as non-cash', () => {
    expect(summary(facts(['price', '0'])).settlement).toBe('SETTLED');
    const waived = summary(
      facts(['price', '10000'], ['pay', '4000'], ['waive', '6000']),
    );
    expect(waived).toMatchObject({
      settlement: 'SETTLED',
      hasWaiver: true,
      netCollected: parseLkr('4000'),
      waived: parseLkr('6000'),
    });
  });

  it('undoes reversed entries', () => {
    const s = summary(
      facts(['price', '10000'], ['pay', '4000', 'p1'], ['reverse', 'r1', 'p1']),
    );
    expect(lkr(s)).toMatchObject({
      netCollected: '0.00',
      settlement: 'UNPAID',
    });
    const unwaived = summary(
      facts(
        ['price', '10000'],
        ['waive', '10000', 'w1'],
        ['reverse', 'r1', 'w1'],
      ),
    );
    expect(unwaived).toMatchObject({ waived: 0, hasWaiver: false });
  });
});

describe('financial guards', () => {
  it('rejects overpayments and payments before a price', async () => {
    const s = summary(facts(['price', '25000'], ['pay', '15000']));
    assertPaymentWithinOutstanding(s, parseLkr('10000'));
    await rejects(
      () => assertPaymentWithinOutstanding(s, parseLkr('10000.01')),
      'PAYMENT_EXCEEDS_OUTSTANDING',
    );
    await rejects(
      () => assertPaymentWithinOutstanding(summary(facts()), 100),
      'APPLICATION_PACKAGE_PRICE_REQUIRED',
    );
  });

  it('limits refunds to credit', async () => {
    const s = summary(
      facts(['price', '25000'], ['pay', '25000'], ['price', '20000']),
    );
    assertRefundWithinCredit(s, parseLkr('5000'));
    await rejects(
      () => assertRefundWithinCredit(s, parseLkr('5000.01')),
      'REFUND_EXCEEDS_CREDIT',
    );
  });

  it('keeps the price at or above the waived amount', async () => {
    const s = summary(facts(['price', '10000'], ['waive', '6000']));
    assertPriceCoversWaived(s, parseLkr('6000'));
    await rejects(
      () => assertPriceCoversWaived(s, parseLkr('5999.99')),
      'PRICE_BELOW_WAIVED_AMOUNT',
    );
  });

  it('reverses an entry once, never a reversal, never below zero collected', async () => {
    const f = facts(
      ['price', '25000'],
      ['pay', '25000', 'p1'],
      ['price', '20000'],
      ['refund', '5000', 'f1'],
      ['pay', '1', 'p2'],
      ['reverse', 'r1', 'p2'],
    );
    const position = replay(f.prices, f.entries);
    const entry = (id: string) => f.entries.find((e) => e.id === id)!;
    await rejects(
      () => assertReversible(position, entry('r1')),
      'LEDGER_ENTRY_NOT_REVERSIBLE',
    );
    await rejects(
      () => assertReversible(position, entry('p2')),
      'LEDGER_ENTRY_ALREADY_REVERSED',
    );
    // 25,000 received and 5,000 refunded: removing the 25,000 goes negative.
    await rejects(
      () => assertReversible(position, entry('p1')),
      'REVERSAL_WOULD_MAKE_COLLECTED_NEGATIVE',
    );
    assertReversible(position, entry('f1'));
  });
});

describe('settlementBlockers (strict closure)', () => {
  const blockers = (f: ReturnType<typeof facts>, requirePrice = false) =>
    settlementBlockers(summary(f), { requirePrice });

  it('settles when nothing is owed either way', () => {
    expect(blockers(facts(['price', '25000'], ['pay', '25000']))).toEqual([]);
    expect(blockers(facts(['price', '0']), true)).toEqual([]);
  });

  it('blocks money owed by the customer until paid or waived', () => {
    // 25,000 agreed, 20,000 paid, +2,000 fee, 3,000 paid, 4,000 waived.
    const owed = facts(
      ['price', '25000'],
      ['pay', '20000'],
      ['price', '27000'],
      ['pay', '3000'],
    );
    expect(blockers(owed)).toEqual(['APPLICATION_OUTSTANDING_BALANCE']);
    expect(
      blockers(
        facts(
          ['price', '25000'],
          ['pay', '20000'],
          ['price', '27000'],
          ['pay', '3000'],
          ['waive', '4000'],
        ),
      ),
    ).toEqual([]);
  });

  it('blocks credit owed to the customer until refunded', () => {
    const credit = facts(
      ['price', '25000'],
      ['pay', '25000'],
      ['price', '20000'],
    );
    expect(blockers(credit)).toEqual([
      'APPLICATION_REFUNDABLE_CREDIT_UNRESOLVED',
    ]);
    expect(
      blockers(
        facts(
          ['price', '25000'],
          ['pay', '25000'],
          ['price', '20000'],
          ['refund', '5000'],
        ),
      ),
    ).toEqual([]);
  });

  it('treats an untouched pre-pricing draft as settled unless a price is required', () => {
    expect(blockers(facts())).toEqual([]);
    // A pre-price deposit refunded in full holds nothing either.
    expect(blockers(facts(['pay', '5000'], ['refund', '5000']))).toEqual([]);
    expect(blockers(facts(['pay', '5000']))).toEqual([
      'APPLICATION_FINANCIAL_UNINITIALIZED_OR_INCONSISTENT',
    ]);
    expect(blockers(facts(), true)).toEqual([
      'APPLICATION_FINANCIAL_UNINITIALIZED_OR_INCONSISTENT',
    ]);
  });
});
