import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../../../generated/prisma/client.js';
import { TransactionManager } from '../../../../prisma/transaction-manager.js';
import type {
  MaintenanceEditable,
  MaintenanceRecord,
  MaintenanceRepository,
  NewMaintenanceRecord,
} from '../interfaces/maintenance.repository.js';

const RECORD_SELECT = {
  id: true,
  tenantId: true,
  vehicleId: true,
  maintenanceType: true,
  performedAt: true,
  odometerKm: true,
  description: true,
  serviceProvider: true,
  cost: true,
  nextServiceDate: true,
  nextServiceOdometerKm: true,
  notes: true,
  recordedByTenantUserId: true,
  recordedBy: { select: { id: true, fullName: true } },
  createdAt: true,
  updatedAt: true,
} as const satisfies Prisma.VehicleMaintenanceRecordSelect;

type RecordRow = Prisma.VehicleMaintenanceRecordGetPayload<{
  select: typeof RECORD_SELECT;
}>;

function toRecord(row: RecordRow): MaintenanceRecord {
  return { ...row, cost: row.cost ? row.cost.toFixed(2) : null };
}

const NEWEST_FIRST = [
  { performedAt: 'desc' },
  { createdAt: 'desc' },
  { id: 'desc' },
] as const satisfies Prisma.VehicleMaintenanceRecordOrderByWithRelationInput[];

@Injectable()
export class PrismaMaintenanceRepository implements MaintenanceRepository {
  constructor(private readonly tx: TransactionManager) {}

  async list(
    tenantId: string,
    vehicleId: string,
    filter: { maintenanceType?: MaintenanceRecord['maintenanceType'] },
    page: { page: number; pageSize: number },
  ): Promise<{ items: MaintenanceRecord[]; total: number }> {
    const where: Prisma.VehicleMaintenanceRecordWhereInput = {
      tenantId,
      vehicleId,
      ...(filter.maintenanceType
        ? { maintenanceType: filter.maintenanceType }
        : {}),
    };
    const [rows, total] = await Promise.all([
      this.tx.client.vehicleMaintenanceRecord.findMany({
        where,
        select: RECORD_SELECT,
        orderBy: [...NEWEST_FIRST],
        skip: (page.page - 1) * page.pageSize,
        take: page.pageSize,
      }),
      this.tx.client.vehicleMaintenanceRecord.count({ where }),
    ]);
    return { items: rows.map(toRecord), total };
  }

  async findById(
    tenantId: string,
    vehicleId: string,
    id: string,
  ): Promise<MaintenanceRecord | null> {
    const row = await this.tx.client.vehicleMaintenanceRecord.findFirst({
      where: { tenantId, vehicleId, id },
      select: RECORD_SELECT,
    });
    return row ? toRecord(row) : null;
  }

  async create(record: NewMaintenanceRecord): Promise<MaintenanceRecord> {
    return toRecord(
      await this.tx.client.vehicleMaintenanceRecord.create({
        data: record,
        select: RECORD_SELECT,
      }),
    );
  }

  async update(
    tenantId: string,
    id: string,
    change: Partial<MaintenanceEditable>,
  ): Promise<MaintenanceRecord> {
    return toRecord(
      await this.tx.client.vehicleMaintenanceRecord.update({
        where: { tenantId_id: { tenantId, id } },
        data: change,
        select: RECORD_SELECT,
      }),
    );
  }

  async servicePlans(
    tenantId: string,
    vehicleIds: string[],
  ): Promise<Map<string, MaintenanceRecord>> {
    if (vehicleIds.length === 0) return new Map();
    const rows = await this.tx.client.vehicleMaintenanceRecord.findMany({
      where: {
        tenantId,
        vehicleId: { in: vehicleIds },
        OR: [
          { nextServiceDate: { not: null } },
          { nextServiceOdometerKm: { not: null } },
        ],
      },
      select: RECORD_SELECT,
      orderBy: [{ vehicleId: 'asc' }, ...NEWEST_FIRST],
      distinct: ['vehicleId'],
    });
    return new Map(rows.map((row) => [row.vehicleId, toRecord(row)]));
  }
}
