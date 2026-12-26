import { Injectable } from '@nestjs/common';
import { AppError } from '../../../common/errors/app-error.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import { violatedUniqueIndex } from '../../../prisma/prisma-errors.js';
import { TransactionManager } from '../../../prisma/transaction-manager.js';
import { type Cents, centsOf, formatLkr } from '../domain/money.js';
import type {
  ApplicationFinanceRepository,
  FinancialHistoryData,
  LedgerEntryRow,
  LedgerEntryView,
  NewClassAmendment,
  NewFinancialClosure,
  NewLedgerEntry,
  NewPriceRevision,
  PriceRevisionRow,
} from '../interfaces/application-finance.repository.js';

const FEE_INDEX = 'package_price_revisions_written_test_fee_key';
const PERMIT_FEE_INDEX = 'package_price_revisions_learner_permit_fee_key';
const PRACTICAL_FEE_INDEX = 'package_price_revisions_practical_test_fee_key';
const CLIENT_REQUEST_INDEX =
  'application_ledger_entries_tenantId_clientRequestId_key';

const PERSON = { select: { id: true, fullName: true } } as const;

const LEDGER_ROW_SELECT = {
  id: true,
  applicationId: true,
  sequence: true,
  type: true,
  amount: true,
  reversesEntryId: true,
} as const satisfies Prisma.ApplicationLedgerEntrySelect;

const LEDGER_VIEW_SELECT = {
  id: true,
  sequence: true,
  type: true,
  amount: true,
  reversesEntryId: true,
  method: true,
  occurredAt: true,
  recordedAt: true,
  recordedBy: PERSON,
  receiptNumber: true,
  referenceNumber: true,
  reason: true,
  notes: true,
} as const satisfies Prisma.ApplicationLedgerEntrySelect;

type LedgerViewRow = Prisma.ApplicationLedgerEntryGetPayload<{
  select: typeof LEDGER_VIEW_SELECT;
}>;

const money = (cents: Cents) => formatLkr(cents);
const maybe = (d: Prisma.Decimal | null) => (d === null ? null : centsOf(d));

function toLedgerRow(
  row: Prisma.ApplicationLedgerEntryGetPayload<{
    select: typeof LEDGER_ROW_SELECT;
  }>,
): LedgerEntryRow {
  return { ...row, amount: centsOf(row.amount) };
}

function toLedgerView(row: LedgerViewRow): LedgerEntryView {
  return { ...row, amount: centsOf(row.amount) };
}

@Injectable()
export class PrismaApplicationFinanceRepository implements ApplicationFinanceRepository {
  constructor(private readonly tx: TransactionManager) {}

  async nextSequence(tenantId: string, applicationId: string): Promise<number> {
    const updated = await this.tx.client.licenceApplication.update({
      where: { tenantId_id: { tenantId, id: applicationId } },
      data: { financialSequence: { increment: 1 } },
      select: { financialSequence: true },
    });
    return updated.financialSequence;
  }

  async currentSequence(
    tenantId: string,
    applicationId: string,
  ): Promise<number> {
    const row = await this.tx.client.licenceApplication.findFirstOrThrow({
      where: { tenantId, id: applicationId },
      select: { financialSequence: true },
    });
    return row.financialSequence;
  }

  async priceRevisions(
    tenantId: string,
    applicationId: string,
  ): Promise<PriceRevisionRow[]> {
    const rows = await this.tx.client.applicationPackagePriceRevision.findMany({
      where: { tenantId, applicationId },
      select: {
        id: true,
        sequence: true,
        revisionNumber: true,
        agreedAmount: true,
      },
      orderBy: { revisionNumber: 'asc' },
    });
    return rows.map(({ agreedAmount, ...r }) => ({
      ...r,
      amount: centsOf(agreedAmount),
    }));
  }

  async ledgerEntries(
    tenantId: string,
    applicationId: string,
  ): Promise<LedgerEntryRow[]> {
    const rows = await this.tx.client.applicationLedgerEntry.findMany({
      where: { tenantId, applicationId },
      select: LEDGER_ROW_SELECT,
      orderBy: { sequence: 'asc' },
    });
    return rows.map(toLedgerRow);
  }

  async findEntryByRequest(
    tenantId: string,
    clientRequestId: string,
  ): Promise<LedgerEntryRow | null> {
    const row = await this.tx.client.applicationLedgerEntry.findFirst({
      where: { tenantId, clientRequestId },
      select: LEDGER_ROW_SELECT,
    });
    return row ? toLedgerRow(row) : null;
  }

  async findEntry(
    tenantId: string,
    applicationId: string,
    id: string,
  ): Promise<LedgerEntryView | null> {
    const row = await this.tx.client.applicationLedgerEntry.findFirst({
      where: { tenantId, applicationId, id },
      select: LEDGER_VIEW_SELECT,
    });
    return row ? toLedgerView(row) : null;
  }

  async createPriceRevision(input: NewPriceRevision): Promise<string> {
    const { previousAmount, agreedAmount, ...rest } = input;
    try {
      const row = await this.tx.client.applicationPackagePriceRevision.create({
        data: {
          ...rest,
          previousAmount:
            previousAmount === null ? null : money(previousAmount),
          agreedAmount: money(agreedAmount),
        },
        select: { id: true },
      });
      return row.id;
    } catch (error) {
      const index = violatedUniqueIndex(error, [
        FEE_INDEX,
        PERMIT_FEE_INDEX,
        PRACTICAL_FEE_INDEX,
      ]);
      if (index === FEE_INDEX) {
        throw new AppError(
          'CONFLICT',
          'WRITTEN_TEST_FEE_ALREADY_RECORDED',
          'A re-examination fee is already recorded for this exam',
        );
      }
      if (index === PRACTICAL_FEE_INDEX) {
        throw new AppError(
          'CONFLICT',
          'PRACTICAL_TEST_REEXAM_FEE_ALREADY_RECORDED',
          'A re-examination fee is already recorded for this practical test',
        );
      }
      if (index === PERMIT_FEE_INDEX) {
        throw new AppError(
          'CONFLICT',
          'LEARNER_PERMIT_FEE_ALREADY_RECORDED',
          'A fee is already recorded for this learner permit',
        );
      }
      throw error;
    }
  }

  permitFeeRevisionFor(
    tenantId: string,
    permitId: string,
  ): Promise<{ id: string } | null> {
    return this.tx.client.applicationPackagePriceRevision.findFirst({
      where: { tenantId, learnerPermitId: permitId },
      select: { id: true },
    });
  }

  practicalFeeRevisionFor(
    tenantId: string,
    attemptId: string,
  ): Promise<{ id: string } | null> {
    return this.tx.client.applicationPackagePriceRevision.findFirst({
      where: { tenantId, practicalTestAttemptId: attemptId },
      select: { id: true },
    });
  }

  async feeRevisionFor(
    tenantId: string,
    attemptId: string,
  ): Promise<{
    id: string;
    agreedAmount: Cents;
    previousAmount: Cents | null;
  } | null> {
    const row = await this.tx.client.applicationPackagePriceRevision.findFirst({
      where: { tenantId, writtenTestAttemptId: attemptId },
      select: { id: true, agreedAmount: true, previousAmount: true },
    });
    return row
      ? {
          id: row.id,
          agreedAmount: centsOf(row.agreedAmount),
          previousAmount:
            row.previousAmount === null ? null : centsOf(row.previousAmount),
        }
      : null;
  }

  async createLedgerEntry(input: NewLedgerEntry): Promise<string> {
    const { amount, ...rest } = input;
    try {
      const row = await this.tx.client.applicationLedgerEntry.create({
        data: { ...rest, amount: money(amount) },
        select: { id: true },
      });
      return row.id;
    } catch (error) {
      if (
        violatedUniqueIndex(error, [CLIENT_REQUEST_INDEX]) ===
        CLIENT_REQUEST_INDEX
      ) {
        throw new AppError(
          'CONFLICT',
          'REQUEST_ID_REUSED',
          'This request id was already used for a different request',
        );
      }
      throw error;
    }
  }

  async classAdditions(
    tenantId: string,
    applicationId: string,
  ): Promise<Map<string, Date>> {
    const lines = await this.tx.client.applicationClassAmendmentLine.findMany({
      where: { tenantId, applicationId, action: 'ADD' },
      select: { amendmentId: true, applicationVehicleClassId: true },
    });
    if (lines.length === 0) return new Map();
    const amendments = await this.tx.client.applicationClassAmendment.findMany({
      where: {
        tenantId,
        applicationId,
        id: { in: [...new Set(lines.map((l) => l.amendmentId))] },
      },
      select: { id: true, createdAt: true },
    });
    const at = new Map(amendments.map((a) => [a.id, a.createdAt]));
    const latest = new Map<string, Date>();
    for (const line of lines) {
      const when = at.get(line.amendmentId)!;
      const seen = latest.get(line.applicationVehicleClassId);
      if (!seen || when > seen)
        latest.set(line.applicationVehicleClassId, when);
    }
    return latest;
  }

  async createClassAmendment(input: NewClassAmendment): Promise<string> {
    const { lines, priceRevisionId, ...rest } = input;
    const client = this.tx.client;
    const row = await client.applicationClassAmendment.create({
      data: {
        ...rest,
        priceRevisionId,
        priceConfirmedUnchanged: priceRevisionId === null,
      },
      select: { id: true },
    });
    await client.applicationClassAmendmentLine.createMany({
      data: lines.map((line) => ({
        ...line,
        tenantId: input.tenantId,
        applicationId: input.applicationId,
        amendmentId: row.id,
      })),
    });
    return row.id;
  }

  async createClosure(input: NewFinancialClosure): Promise<void> {
    const {
      agreedAmount,
      netCollected,
      waivedBefore,
      outstandingBefore,
      creditBefore,
      outstandingAfter,
      creditAfter,
      ...rest
    } = input;
    await this.tx.client.applicationFinancialClosure.create({
      data: {
        ...rest,
        agreedAmount: agreedAmount === null ? null : money(agreedAmount),
        netCollected: money(netCollected),
        waivedBefore: money(waivedBefore),
        outstandingBefore: money(outstandingBefore),
        creditBefore: money(creditBefore),
        outstandingAfter: money(outstandingAfter),
        creditAfter: money(creditAfter),
      },
      select: { id: true },
    });
  }

  async history(
    tenantId: string,
    applicationId: string,
  ): Promise<FinancialHistoryData> {
    const client = this.tx.client;
    const where = { tenantId, applicationId };
    const revisions = await client.applicationPackagePriceRevision.findMany({
      where,
      select: {
        id: true,
        sequence: true,
        revisionNumber: true,
        previousAmount: true,
        agreedAmount: true,
        reasonCode: true,
        notes: true,
        writtenTestAttemptId: true,
        learnerPermitId: true,
        practicalTestAttemptId: true,
        agreedBy: PERSON,
        agreedAt: true,
      },
      orderBy: { sequence: 'asc' },
    });
    const entries = await client.applicationLedgerEntry.findMany({
      where,
      select: LEDGER_VIEW_SELECT,
      orderBy: { sequence: 'asc' },
    });
    const amendments = await client.applicationClassAmendment.findMany({
      where,
      select: {
        id: true,
        sequence: true,
        reason: true,
        customerRequestNotes: true,
        priceRevisionId: true,
        priceConfirmedUnchanged: true,
        createdBy: PERSON,
        createdAt: true,
        lines: {
          select: {
            action: true,
            applicationVehicleClass: {
              select: {
                vehicleClass: { select: { id: true, code: true, name: true } },
              },
            },
          },
        },
      },
      orderBy: { sequence: 'asc' },
    });
    const closure = await client.applicationFinancialClosure.findFirst({
      where,
      select: {
        id: true,
        sequence: true,
        terminalStatus: true,
        agreedAmount: true,
        netCollected: true,
        waivedBefore: true,
        outstandingBefore: true,
        creditBefore: true,
        outstandingAfter: true,
        creditAfter: true,
        disposition: true,
        waiverEntryId: true,
        reason: true,
        closedBy: PERSON,
        closedAt: true,
      },
    });
    return {
      revisions: revisions.map((r) => ({
        ...r,
        previousAmount: maybe(r.previousAmount),
        agreedAmount: centsOf(r.agreedAmount),
      })),
      entries: entries.map(toLedgerView),
      amendments: amendments.map(({ lines, ...a }) => ({
        ...a,
        lines: lines.map((l) => ({
          action: l.action,
          vehicleClass: l.applicationVehicleClass.vehicleClass,
        })),
      })),
      closure: closure
        ? {
            ...closure,
            agreedAmount: maybe(closure.agreedAmount),
            netCollected: centsOf(closure.netCollected),
            waivedBefore: centsOf(closure.waivedBefore),
            outstandingBefore: centsOf(closure.outstandingBefore),
            creditBefore: centsOf(closure.creditBefore),
            outstandingAfter: centsOf(closure.outstandingAfter),
            creditAfter: centsOf(closure.creditAfter),
          }
        : null,
    };
  }
}
