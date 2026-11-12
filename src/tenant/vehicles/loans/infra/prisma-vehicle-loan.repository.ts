import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../../../generated/prisma/client.js';
import { VehicleAccessType } from '../../../../generated/prisma/enums.js';
import { TransactionManager } from '../../../../prisma/transaction-manager.js';
import {
  BOOKING_RECORD_SELECT,
  BRANCH_SUMMARY,
  cancelData,
  handoverData,
  NEWEST_START_FIRST,
  returnData,
} from '../../availability/infra/booking-select.js';
import type {
  CancelChange,
  HandoverChange,
  ReturnChange,
} from '../../availability/interfaces/booking-parties.js';
import type {
  LoanChange,
  LoanListFilter,
  NewVehicleLoan,
  VehicleLoan,
  VehicleLoanRepository,
} from '../interfaces/vehicle-loan.repository.js';

const LOAN_SELECT = {
  ...BOOKING_RECORD_SELECT,
  lenderBranch: BRANCH_SUMMARY,
  branch: BRANCH_SUMMARY,
} as const satisfies Prisma.BranchVehicleAccessSelect;

type LoanRow = Prisma.BranchVehicleAccessGetPayload<{
  select: typeof LOAN_SELECT;
}>;

function toLoan(row: LoanRow): VehicleLoan {
  const { branch, lenderBranch, vehicle, ...rest } = row;
  return {
    ...rest,
    vehicle: { ...vehicle },
    // INTERNAL_LOAN rows always have a lender branch (DB CHECK).
    lenderBranch: lenderBranch!,
    borrowerBranch: branch,
  };
}

const LOAN = { accessType: VehicleAccessType.INTERNAL_LOAN } as const;

@Injectable()
export class PrismaVehicleLoanRepository implements VehicleLoanRepository {
  constructor(private readonly tx: TransactionManager) {}

  async findById(tenantId: string, id: string): Promise<VehicleLoan | null> {
    const row = await this.tx.client.branchVehicleAccess.findFirst({
      where: { tenantId, id, ...LOAN },
      select: LOAN_SELECT,
    });
    return row ? toLoan(row) : null;
  }

  async listForBranch(
    tenantId: string,
    branchId: string,
    filter: LoanListFilter,
    page: { page: number; pageSize: number },
  ): Promise<{ items: VehicleLoan[]; total: number }> {
    const side: Prisma.BranchVehicleAccessWhereInput =
      filter.direction === 'IN'
        ? { branchId }
        : filter.direction === 'OUT'
          ? { lenderBranchId: branchId }
          : { OR: [{ branchId }, { lenderBranchId: branchId }] };
    const where: Prisma.BranchVehicleAccessWhereInput = {
      tenantId,
      ...LOAN,
      ...side,
      ...(filter.status ? { status: filter.status } : {}),
    };
    const [rows, total] = await Promise.all([
      this.tx.client.branchVehicleAccess.findMany({
        where,
        select: LOAN_SELECT,
        orderBy: [...NEWEST_START_FIRST],
        skip: (page.page - 1) * page.pageSize,
        take: page.pageSize,
      }),
      this.tx.client.branchVehicleAccess.count({ where }),
    ]);
    return { items: rows.map(toLoan), total };
  }

  async create(loan: NewVehicleLoan): Promise<VehicleLoan> {
    return toLoan(
      await this.tx.client.branchVehicleAccess.create({
        data: { ...loan, ...LOAN },
        select: LOAN_SELECT,
      }),
    );
  }

  update(tenantId: string, id: string, change: LoanChange) {
    return this.write(tenantId, id, change);
  }

  handOver(tenantId: string, id: string, change: HandoverChange) {
    return this.write(tenantId, id, handoverData(change));
  }

  markReturned(tenantId: string, id: string, change: ReturnChange) {
    return this.write(tenantId, id, returnData(change));
  }

  cancel(tenantId: string, id: string, change: CancelChange) {
    return this.write(tenantId, id, cancelData(change));
  }

  private async write(
    tenantId: string,
    id: string,
    data: Prisma.BranchVehicleAccessUncheckedUpdateInput,
  ): Promise<VehicleLoan> {
    return toLoan(
      await this.tx.client.branchVehicleAccess.update({
        where: { tenantId_id: { tenantId, id } },
        data,
        select: LOAN_SELECT,
      }),
    );
  }
}
