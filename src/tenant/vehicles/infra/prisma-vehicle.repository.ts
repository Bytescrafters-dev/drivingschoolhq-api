import { Injectable } from '@nestjs/common';
import { AppError } from '../../../common/errors/app-error.js';
import type { Prisma } from '../../../generated/prisma/client.js';
import {
  VehicleAccessType,
  VehicleBookingStatus,
  VehicleOwnershipType,
  VehicleStatus,
  VehicleTrainingCertificateStatus,
} from '../../../generated/prisma/enums.js';
import { violatedUniqueIndex } from '../../../prisma/prisma-errors.js';
import { TransactionManager } from '../../../prisma/transaction-manager.js';
import type {
  NewOdometerReading,
  NewVehicle,
  OdometerReading,
  Vehicle,
  VehicleClassCount,
  VehicleDetails,
  VehicleHolding,
  VehicleListFilter,
  VehicleRepository,
} from '../interfaces/vehicle.repository.js';

const VEHICLE_SELECT = {
  id: true,
  tenantId: true,
  ownershipType: true,
  homeBranchId: true,
  homeBranch: { select: { id: true, name: true, status: true } },
  vehicleClassId: true,
  registrationNumber: true,
  make: true,
  model: true,
  year: true,
  transmission: true,
  hasDualControls: true,
  status: true,
  retiredAt: true,
  currentOdometerKm: true,
  revenueLicenceNumber: true,
  revenueLicenceExpiresOn: true,
  insuranceProvider: true,
  insurancePolicyNumber: true,
  insuranceExpiresOn: true,
  createdByTenantUserId: true,
  createdAt: true,
  updatedAt: true,
} as const satisfies Prisma.VehicleSelect;

const READING_SELECT = {
  id: true,
  tenantId: true,
  vehicleId: true,
  readingKm: true,
  recordedAt: true,
  sourceType: true,
  sourceId: true,
  recordedByTenantUserId: true,
  recordedBy: { select: { id: true, fullName: true } },
  notes: true,
  createdAt: true,
} as const satisfies Prisma.VehicleOdometerReadingSelect;

const REGISTRATION_INDEX = 'vehicles_tenantId_registrationNumber_key';

/** Registration numbers are unique per tenant only, so nothing leaks. */
function mapUniqueViolation(error: unknown): never {
  if (violatedUniqueIndex(error, [REGISTRATION_INDEX]) === REGISTRATION_INDEX) {
    throw new AppError(
      'CONFLICT',
      'VEHICLE_REGISTRATION_TAKEN',
      'This school already has a vehicle with this registration number',
    );
  }
  throw error;
}

/** A branch's vehicles: its own, those on an active loan/rental-in to it. */
function branchWhere(
  tenantId: string,
  branchId: string,
  holding: VehicleHolding | undefined,
): Prisma.VehicleWhereInput {
  const own: Prisma.VehicleWhereInput = { homeBranchId: branchId };
  const held = (accessType: VehicleAccessType): Prisma.VehicleWhereInput => ({
    accesses: {
      some: { branchId, accessType, status: VehicleBookingStatus.ACTIVE },
    },
  });
  const borrowed = held(VehicleAccessType.INTERNAL_LOAN);
  const rentedIn = held(VehicleAccessType.RENTAL_IN);
  if (holding === 'OWN') return { tenantId, ...own };
  if (holding === 'BORROWED') return { tenantId, ...borrowed };
  if (holding === 'RENTED_IN') return { tenantId, ...rentedIn };
  return { tenantId, OR: [own, borrowed, rentedIn] };
}

function filterWhere(filter: VehicleListFilter): Prisma.VehicleWhereInput[] {
  const where: Prisma.VehicleWhereInput[] = [];
  if (filter.status) where.push({ status: filter.status });
  if (filter.ids) where.push({ id: { in: filter.ids } });
  if (filter.withoutTrainingCertificate) {
    where.push({
      ownershipType: VehicleOwnershipType.TENANT_OWNED,
      trainingCertificates: {
        none: { status: VehicleTrainingCertificateStatus.RECORDED },
      },
    });
  }
  if (filter.vehicleClassId) {
    where.push({ vehicleClassId: filter.vehicleClassId });
  }
  if (filter.search) {
    where.push({
      OR: [
        {
          registrationNumber: { contains: filter.search, mode: 'insensitive' },
        },
        { make: { contains: filter.search, mode: 'insensitive' } },
        { model: { contains: filter.search, mode: 'insensitive' } },
      ],
    });
  }
  return where;
}

@Injectable()
export class PrismaVehicleRepository implements VehicleRepository {
  constructor(private readonly tx: TransactionManager) {}

  async listForBranch(
    tenantId: string,
    branchId: string,
    filter: VehicleListFilter,
    page: { page: number; pageSize: number },
  ): Promise<{ items: Vehicle[]; total: number }> {
    const where: Prisma.VehicleWhereInput = {
      AND: [
        branchWhere(tenantId, branchId, filter.holding),
        ...filterWhere(filter),
      ],
    };
    const [items, total] = await Promise.all([
      this.tx.client.vehicle.findMany({
        where,
        select: VEHICLE_SELECT,
        orderBy: [{ registrationNumber: 'asc' }, { id: 'asc' }],
        skip: (page.page - 1) * page.pageSize,
        take: page.pageSize,
      }),
      this.tx.client.vehicle.count({ where }),
    ]);
    return { items, total };
  }

  async classCountsForBranch(
    tenantId: string,
    branchId: string,
    filter: Omit<VehicleListFilter, 'vehicleClassId'>,
  ): Promise<VehicleClassCount[]> {
    const groups = await this.tx.client.vehicle.groupBy({
      by: ['vehicleClassId'],
      where: {
        AND: [
          branchWhere(tenantId, branchId, filter.holding),
          ...filterWhere(filter),
        ],
      },
      _count: { _all: true },
    });
    return groups.map((g) => ({
      vehicleClassId: g.vehicleClassId,
      count: g._count._all,
    }));
  }

  findById(tenantId: string, id: string): Promise<Vehicle | null> {
    return this.tx.client.vehicle.findUnique({
      where: { tenantId_id: { tenantId, id } },
      select: VEHICLE_SELECT,
    });
  }

  findByIds(tenantId: string, ids: string[]): Promise<Vehicle[]> {
    if (ids.length === 0) return Promise.resolve([]);
    return this.tx.client.vehicle.findMany({
      where: { tenantId, id: { in: ids } },
      select: VEHICLE_SELECT,
    });
  }

  candidatesForClass(
    tenantId: string,
    branchId: string,
    vehicleClassId: string,
  ): Promise<Vehicle[]> {
    return this.tx.client.vehicle.findMany({
      where: {
        tenantId,
        vehicleClassId,
        status: { not: VehicleStatus.RETIRED },
        OR: [
          { homeBranchId: branchId },
          {
            accesses: {
              some: {
                branchId,
                status: {
                  in: [
                    VehicleBookingStatus.SCHEDULED,
                    VehicleBookingStatus.ACTIVE,
                  ],
                },
              },
            },
          },
        ],
      },
      select: VEHICLE_SELECT,
      orderBy: [{ registrationNumber: 'asc' }, { id: 'asc' }],
    });
  }

  findByRegistration(
    tenantId: string,
    registrationNumber: string,
  ): Promise<Vehicle | null> {
    return this.tx.client.vehicle.findUnique({
      where: { tenantId_registrationNumber: { tenantId, registrationNumber } },
      select: VEHICLE_SELECT,
    });
  }

  searchExternal(
    tenantId: string,
    search: string | undefined,
    limit: number,
  ): Promise<Vehicle[]> {
    return this.tx.client.vehicle.findMany({
      where: {
        AND: [
          { tenantId, ownershipType: VehicleOwnershipType.EXTERNAL },
          ...filterWhere({ search }),
        ],
      },
      select: VEHICLE_SELECT,
      orderBy: [{ registrationNumber: 'asc' }, { id: 'asc' }],
      take: limit,
    });
  }

  async lockById(tenantId: string, id: string): Promise<Vehicle | null> {
    await this.tx.client.$queryRaw`
      SELECT id FROM vehicles
      WHERE id = ${id}::uuid AND "tenantId" = ${tenantId}::uuid
      FOR UPDATE`;
    return this.findById(tenantId, id);
  }

  countFleet(tenantId: string): Promise<number> {
    return this.tx.client.vehicle.count({
      where: {
        tenantId,
        ownershipType: VehicleOwnershipType.TENANT_OWNED,
        status: { not: VehicleStatus.RETIRED },
      },
    });
  }

  async create(vehicle: NewVehicle): Promise<Vehicle> {
    try {
      return await this.tx.client.vehicle.create({
        data: vehicle,
        select: VEHICLE_SELECT,
      });
    } catch (error) {
      mapUniqueViolation(error);
    }
  }

  async update(
    tenantId: string,
    id: string,
    change: Partial<VehicleDetails>,
  ): Promise<Vehicle> {
    try {
      return await this.tx.client.vehicle.update({
        where: { tenantId_id: { tenantId, id } },
        data: change,
        select: VEHICLE_SELECT,
      });
    } catch (error) {
      mapUniqueViolation(error);
    }
  }

  setStatus(
    tenantId: string,
    id: string,
    status: VehicleStatus,
    retiredAt: Date | null,
  ): Promise<Vehicle> {
    return this.tx.client.vehicle.update({
      where: { tenantId_id: { tenantId, id } },
      data: { status, retiredAt },
      select: VEHICLE_SELECT,
    });
  }

  setHomeBranch(
    tenantId: string,
    id: string,
    branchId: string,
  ): Promise<Vehicle> {
    return this.tx.client.vehicle.update({
      where: { tenantId_id: { tenantId, id } },
      data: { homeBranchId: branchId },
      select: VEHICLE_SELECT,
    });
  }

  async recordOdometer(reading: NewOdometerReading): Promise<OdometerReading> {
    const created = await this.tx.client.vehicleOdometerReading.create({
      data: reading,
      select: READING_SELECT,
    });
    await this.tx.client.vehicle.update({
      where: {
        tenantId_id: { tenantId: reading.tenantId, id: reading.vehicleId },
      },
      data: { currentOdometerKm: reading.readingKm },
      select: { id: true },
    });
    return created;
  }

  latestOdometerReading(
    tenantId: string,
    vehicleId: string,
  ): Promise<OdometerReading | null> {
    return this.tx.client.vehicleOdometerReading.findFirst({
      where: { tenantId, vehicleId },
      select: READING_SELECT,
      orderBy: [{ recordedAt: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
    });
  }

  async listOdometerReadings(
    tenantId: string,
    vehicleId: string,
    page: { page: number; pageSize: number },
  ): Promise<{ items: OdometerReading[]; total: number }> {
    const where = { tenantId, vehicleId };
    const [items, total] = await Promise.all([
      this.tx.client.vehicleOdometerReading.findMany({
        where,
        select: READING_SELECT,
        orderBy: [
          { recordedAt: 'desc' },
          { createdAt: 'desc' },
          { id: 'desc' },
        ],
        skip: (page.page - 1) * page.pageSize,
        take: page.pageSize,
      }),
      this.tx.client.vehicleOdometerReading.count({ where }),
    ]);
    return { items, total };
  }
}
