import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../../../generated/prisma/client.js';
import {
  RentalRateType,
  VehicleAccessType,
  type VehicleBookingStatus,
} from '../../../../generated/prisma/enums.js';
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
  NewVehicleRentalIn,
  RentalInChange,
  VehicleRentalIn,
  VehicleRentalInRepository,
} from '../interfaces/vehicle-rental-in.repository.js';

const RENTAL_SELECT = {
  ...BOOKING_RECORD_SELECT,
  branch: BRANCH_SUMMARY,
  provider: true,
  providerContact: true,
  rateType: true,
  rateAmount: true,
  estimatedAmount: true,
  finalAmount: true,
} as const satisfies Prisma.BranchVehicleAccessSelect;

type RentalRow = Prisma.BranchVehicleAccessGetPayload<{
  select: typeof RENTAL_SELECT;
}>;

const money = (d: Prisma.Decimal | null) => (d ? d.toFixed(2) : null);

function toRental(row: RentalRow): VehicleRentalIn {
  return {
    ...row,
    // RENTAL_IN rows always have a provider and a rate (DB CHECK).
    provider: row.provider!,
    rateType: row.rateType ?? RentalRateType.FREE,
    rateAmount: money(row.rateAmount) ?? '0.00',
    estimatedAmount: money(row.estimatedAmount),
    finalAmount: money(row.finalAmount),
  };
}

const RENTAL_IN = { accessType: VehicleAccessType.RENTAL_IN } as const;

@Injectable()
export class PrismaVehicleRentalInRepository implements VehicleRentalInRepository {
  constructor(private readonly tx: TransactionManager) {}

  async findById(
    tenantId: string,
    id: string,
  ): Promise<VehicleRentalIn | null> {
    const row = await this.tx.client.branchVehicleAccess.findFirst({
      where: { tenantId, id, ...RENTAL_IN },
      select: RENTAL_SELECT,
    });
    return row ? toRental(row) : null;
  }

  async listForBranch(
    tenantId: string,
    branchId: string,
    filter: { status?: VehicleBookingStatus },
    page: { page: number; pageSize: number },
  ): Promise<{ items: VehicleRentalIn[]; total: number }> {
    const where: Prisma.BranchVehicleAccessWhereInput = {
      tenantId,
      branchId,
      ...RENTAL_IN,
      ...(filter.status ? { status: filter.status } : {}),
    };
    const [rows, total] = await Promise.all([
      this.tx.client.branchVehicleAccess.findMany({
        where,
        select: RENTAL_SELECT,
        orderBy: [...NEWEST_START_FIRST],
        skip: (page.page - 1) * page.pageSize,
        take: page.pageSize,
      }),
      this.tx.client.branchVehicleAccess.count({ where }),
    ]);
    return { items: rows.map(toRental), total };
  }

  async create(rental: NewVehicleRentalIn): Promise<VehicleRentalIn> {
    return toRental(
      await this.tx.client.branchVehicleAccess.create({
        data: { ...rental, ...RENTAL_IN },
        select: RENTAL_SELECT,
      }),
    );
  }

  update(tenantId: string, id: string, change: RentalInChange) {
    return this.write(tenantId, id, change);
  }

  handOver(tenantId: string, id: string, change: HandoverChange) {
    return this.write(tenantId, id, handoverData(change));
  }

  markReturned(
    tenantId: string,
    id: string,
    change: ReturnChange & { finalAmount: string },
  ) {
    return this.write(tenantId, id, {
      ...returnData(change),
      finalAmount: change.finalAmount,
    });
  }

  cancel(tenantId: string, id: string, change: CancelChange) {
    return this.write(tenantId, id, cancelData(change));
  }

  private async write(
    tenantId: string,
    id: string,
    data: Prisma.BranchVehicleAccessUncheckedUpdateInput,
  ): Promise<VehicleRentalIn> {
    return toRental(
      await this.tx.client.branchVehicleAccess.update({
        where: { tenantId_id: { tenantId, id } },
        data,
        select: RENTAL_SELECT,
      }),
    );
  }
}
