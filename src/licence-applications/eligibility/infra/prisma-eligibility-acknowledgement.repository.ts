import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../../generated/prisma/client.js';
import { TransactionManager } from '../../../prisma/transaction-manager.js';
import type {
  AcknowledgementRow,
  AcknowledgementView,
  EligibilityAcknowledgementRepository,
  NewAcknowledgement,
} from '../interfaces/eligibility-acknowledgement.repository.js';

const ROW_SELECT = {
  id: true,
  eligibilityRuleId: true,
  scopeKey: true,
  outcome: true,
  fingerprint: true,
  acknowledgedAt: true,
} as const satisfies Prisma.ApplicationEligibilityAcknowledgementSelect;

@Injectable()
export class PrismaEligibilityAcknowledgementRepository implements EligibilityAcknowledgementRepository {
  constructor(private readonly tx: TransactionManager) {}

  list(tenantId: string, applicationId: string): Promise<AcknowledgementRow[]> {
    return this.tx.client.applicationEligibilityAcknowledgement.findMany({
      where: { tenantId, applicationId },
      select: ROW_SELECT,
      orderBy: [{ acknowledgedAt: 'desc' }, { id: 'desc' }],
    });
  }

  async createMany(rows: NewAcknowledgement[]): Promise<void> {
    if (rows.length === 0) return;
    await this.tx.client.applicationEligibilityAcknowledgement.createMany({
      data: rows.map((row) => ({
        ...row,
        evidence: row.evidence as Prisma.InputJsonValue,
      })),
    });
  }

  history(
    tenantId: string,
    applicationId: string,
  ): Promise<AcknowledgementView[]> {
    return this.tx.client.applicationEligibilityAcknowledgement
      .findMany({
        where: { tenantId, applicationId },
        select: {
          ...ROW_SELECT,
          evaluationPoint: true,
          evaluatedForDate: true,
          evidence: true,
          notes: true,
          acknowledgedBy: { select: { id: true, fullName: true } },
          eligibilityRule: { select: { id: true, code: true, title: true } },
        },
        orderBy: [{ acknowledgedAt: 'desc' }, { id: 'desc' }],
      })
      .then((rows) =>
        rows.map(({ eligibilityRule, ...row }) => ({
          ...row,
          rule: eligibilityRule,
        })),
      );
  }
}
