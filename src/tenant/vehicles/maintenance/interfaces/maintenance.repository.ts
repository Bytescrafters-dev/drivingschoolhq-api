import type { MaintenanceType } from '../../../../generated/prisma/enums.js';

export const MAINTENANCE_REPOSITORY = Symbol('MAINTENANCE_REPOSITORY');

/** Fields that may change after a record is created. */
export interface MaintenanceEditable {
  maintenanceType: MaintenanceType;
  description: string;
  serviceProvider: string | null;
  /** LKR as a 2-decimal string (e.g. "15000.00"). */
  cost: string | null;
  /** Calendar date (UTC midnight). */
  nextServiceDate: Date | null;
  nextServiceOdometerKm: number | null;
  notes: string | null;
}

export interface MaintenanceRecord extends MaintenanceEditable {
  id: string;
  tenantId: string;
  vehicleId: string;
  performedAt: Date;
  odometerKm: number | null;
  recordedByTenantUserId: string;
  recordedBy: { id: string; fullName: string } | null;
  createdAt: Date;
  updatedAt: Date;
}

export type NewMaintenanceRecord = MaintenanceEditable & {
  tenantId: string;
  vehicleId: string;
  performedAt: Date;
  odometerKm: number | null;
  recordedByTenantUserId: string;
};

/**
 * Maintenance history of vehicles. Tenant-scoped; callers have already
 * verified access to the vehicle.
 */
export interface MaintenanceRepository {
  /** Newest first. */
  list(
    tenantId: string,
    vehicleId: string,
    filter: { maintenanceType?: MaintenanceType },
    page: { page: number; pageSize: number },
  ): Promise<{ items: MaintenanceRecord[]; total: number }>;
  findById(
    tenantId: string,
    vehicleId: string,
    id: string,
  ): Promise<MaintenanceRecord | null>;
  create(record: NewMaintenanceRecord): Promise<MaintenanceRecord>;
  update(
    tenantId: string,
    id: string,
    change: Partial<MaintenanceEditable>,
  ): Promise<MaintenanceRecord>;
  /**
   * Per vehicle, the latest record (by performedAt) that sets a next service
   * date or km: the vehicle's current service plan.
   */
  servicePlans(
    tenantId: string,
    vehicleIds: string[],
  ): Promise<Map<string, MaintenanceRecord>>;
}
