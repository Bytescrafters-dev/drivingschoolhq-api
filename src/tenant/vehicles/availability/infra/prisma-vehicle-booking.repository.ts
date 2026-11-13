import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../../../generated/prisma/client.js';
import {
  VehicleAccessType,
  type VehicleBookingStatus,
} from '../../../../generated/prisma/enums.js';
import { TransactionManager } from '../../../../prisma/transaction-manager.js';
import { OPEN_BOOKING_STATUSES } from '../booking-period.js';
import type {
  VehicleBooking,
  VehicleBookingRepository,
} from '../interfaces/vehicle-booking.repository.js';

const ACCESS_SELECT = {
  id: true,
  vehicleId: true,
  accessType: true,
  status: true,
  startsAt: true,
  endsAt: true,
  handedOverAt: true,
  returnedAt: true,
  cancelledAt: true,
  branchId: true,
  branch: { select: { id: true, name: true } },
} as const satisfies Prisma.BranchVehicleAccessSelect;

const RENTAL_OUT_SELECT = {
  id: true,
  vehicleId: true,
  status: true,
  startsAt: true,
  endsAt: true,
  handedOverAt: true,
  returnedAt: true,
  cancelledAt: true,
  renterName: true,
} as const satisfies Prisma.VehicleRentalOutSelect;

type AccessRow = Prisma.BranchVehicleAccessGetPayload<{
  select: typeof ACCESS_SELECT;
}>;
type RentalOutRow = Prisma.VehicleRentalOutGetPayload<{
  select: typeof RENTAL_OUT_SELECT;
}>;

function fromAccess(row: AccessRow): VehicleBooking {
  return {
    id: row.id,
    kind: row.accessType,
    vehicleId: row.vehicleId,
    status: row.status,
    startsAt: row.startsAt,
    endsAt: row.endsAt,
    handedOverAt: row.handedOverAt,
    returnedAt: row.returnedAt,
    cancelledAt: row.cancelledAt,
    branchId: row.branchId,
    branch: row.branch,
    renterName: null,
  };
}

function fromRentalOut(row: RentalOutRow): VehicleBooking {
  return {
    id: row.id,
    kind: 'RENTAL_OUT',
    vehicleId: row.vehicleId,
    status: row.status,
    startsAt: row.startsAt,
    endsAt: row.endsAt,
    handedOverAt: row.handedOverAt,
    returnedAt: row.returnedAt,
    cancelledAt: row.cancelledAt,
    branchId: null,
    branch: null,
    renterName: row.renterName,
  };
}

const NEWEST_FIRST = (a: VehicleBooking, b: VehicleBooking) =>
  b.startsAt.getTime() - a.startsAt.getTime() || (a.id < b.id ? 1 : -1);

@Injectable()
export class PrismaVehicleBookingRepository implements VehicleBookingRepository {
  constructor(private readonly tx: TransactionManager) {}

  async openForVehicles(
    tenantId: string,
    vehicleIds: string[],
  ): Promise<VehicleBooking[]> {
    if (vehicleIds.length === 0) return [];
    const where = {
      tenantId,
      vehicleId: { in: vehicleIds },
      status: { in: OPEN_BOOKING_STATUSES },
    };
    const [accesses, rentalOuts] = await Promise.all([
      this.tx.client.branchVehicleAccess.findMany({
        where,
        select: ACCESS_SELECT,
      }),
      this.tx.client.vehicleRentalOut.findMany({
        where,
        select: RENTAL_OUT_SELECT,
      }),
    ]);
    return [...accesses.map(fromAccess), ...rentalOuts.map(fromRentalOut)].sort(
      (a, b) => a.startsAt.getTime() - b.startsAt.getTime(),
    );
  }

  async rentalInBranchIds(
    tenantId: string,
    vehicleId: string,
  ): Promise<string[]> {
    const rows = await this.tx.client.branchVehicleAccess.findMany({
      // Only rentals that actually happened (handed over): one cancelled
      // before handover doesn't grant lasting visibility.
      where: {
        tenantId,
        vehicleId,
        accessType: VehicleAccessType.RENTAL_IN,
        handedOverAt: { not: null },
      },
      select: { branchId: true },
      distinct: ['branchId'],
    });
    return rows.map((r) => r.branchId);
  }

  async listForVehicle(
    tenantId: string,
    vehicleId: string,
    filter: { status?: VehicleBookingStatus },
    page: { page: number; pageSize: number },
  ): Promise<{ items: VehicleBooking[]; total: number }> {
    const where = {
      tenantId,
      vehicleId,
      ...(filter.status ? { status: filter.status } : {}),
    };
    // Merge two sorted streams: the first page*pageSize rows of each are
    // enough to fill the requested page.
    const take = page.page * page.pageSize;
    const orderBy = [{ startsAt: 'desc' as const }, { id: 'desc' as const }];
    const [accesses, rentalOuts, accessCount, rentalOutCount] =
      await Promise.all([
        this.tx.client.branchVehicleAccess.findMany({
          where,
          select: ACCESS_SELECT,
          orderBy,
          take,
        }),
        this.tx.client.vehicleRentalOut.findMany({
          where,
          select: RENTAL_OUT_SELECT,
          orderBy,
          take,
        }),
        this.tx.client.branchVehicleAccess.count({ where }),
        this.tx.client.vehicleRentalOut.count({ where }),
      ]);
    const merged = [
      ...accesses.map(fromAccess),
      ...rentalOuts.map(fromRentalOut),
    ].sort(NEWEST_FIRST);
    return {
      items: merged.slice((page.page - 1) * page.pageSize, take),
      total: accessCount + rentalOutCount,
    };
  }
}
