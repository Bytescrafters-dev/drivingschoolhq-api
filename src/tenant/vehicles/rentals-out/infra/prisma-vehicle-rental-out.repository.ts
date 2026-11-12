import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../../../generated/prisma/client.js';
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
  NewVehicleRentalOut,
  RentalOutChange,
  VehicleRentalOut,
  VehicleRentalOutRepository,
} from '../interfaces/vehicle-rental-out.repository.js';

const RENTAL_SELECT = {
  ...BOOKING_RECORD_SELECT,
  homeBranch: BRANCH_SUMMARY,
  renterName: true,
  renterPhone: true,
  renterReference: true,
  rateType: true,
  rateAmount: true,
  estimatedAmount: true,
  finalAmount: true,
} as const satisfies Prisma.VehicleRentalOutSelect;

type RentalRow = Prisma.VehicleRentalOutGetPayload<{
  select: typeof RENTAL_SELECT;
}>;

const money = (d: Prisma.Decimal | null) => (d ? d.toFixed(2) : null);

function toRental(row: RentalRow): VehicleRentalOut {
  return {
    ...row,
    rateAmount: row.rateAmount.toFixed(2),
    estimatedAmount: money(row.estimatedAmount),
    finalAmount: money(row.finalAmount),
  };
}

@Injectable()
export class PrismaVehicleRentalOutRepository implements VehicleRentalOutRepository {
  constructor(private readonly tx: TransactionManager) {}

  async findById(
    tenantId: string,
    id: string,
  ): Promise<VehicleRentalOut | null> {
    const row = await this.tx.client.vehicleRentalOut.findFirst({
      where: { tenantId, id },
      select: RENTAL_SELECT,
    });
    return row ? toRental(row) : null;
  }

  async listForBranch(
    tenantId: string,
    homeBranchId: string,
    filter: { status?: RentalRow['status'] },
    page: { page: number; pageSize: number },
  ): Promise<{ items: VehicleRentalOut[]; total: number }> {
    const where: Prisma.VehicleRentalOutWhereInput = {
      tenantId,
      homeBranchId,
      ...(filter.status ? { status: filter.status } : {}),
    };
    const [rows, total] = await Promise.all([
      this.tx.client.vehicleRentalOut.findMany({
        where,
        select: RENTAL_SELECT,
        orderBy: [...NEWEST_START_FIRST],
        skip: (page.page - 1) * page.pageSize,
        take: page.pageSize,
      }),
      this.tx.client.vehicleRentalOut.count({ where }),
    ]);
    return { items: rows.map(toRental), total };
  }

  async create(rental: NewVehicleRentalOut): Promise<VehicleRentalOut> {
    return toRental(
      await this.tx.client.vehicleRentalOut.create({
        data: rental,
        select: RENTAL_SELECT,
      }),
    );
  }

  update(tenantId: string, id: string, change: RentalOutChange) {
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
    data: Prisma.VehicleRentalOutUncheckedUpdateInput,
  ): Promise<VehicleRentalOut> {
    return toRental(
      await this.tx.client.vehicleRentalOut.update({
        where: { tenantId_id: { tenantId, id } },
        data,
        select: RENTAL_SELECT,
      }),
    );
  }
}
