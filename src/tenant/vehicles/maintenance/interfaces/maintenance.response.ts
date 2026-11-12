import { toIsoDate } from '../../../../common/time/calendar-date.js';
import type { MaintenanceType } from '../../../../generated/prisma/enums.js';
import type { MaintenanceRecord } from './maintenance.repository.js';

export interface MaintenanceRecordResponse {
  id: string;
  vehicleId: string;
  maintenanceType: MaintenanceType;
  performedAt: Date;
  odometerKm: number | null;
  description: string;
  serviceProvider: string | null;
  /** LKR, 2-decimal string. */
  cost: string | null;
  nextServiceDate: string | null;
  nextServiceOdometerKm: number | null;
  notes: string | null;
  recordedBy: { id: string; fullName: string } | null;
  createdAt: Date;
  updatedAt: Date;
}

export function toMaintenanceRecordResponse(
  record: MaintenanceRecord,
): MaintenanceRecordResponse {
  return {
    id: record.id,
    vehicleId: record.vehicleId,
    maintenanceType: record.maintenanceType,
    performedAt: record.performedAt,
    odometerKm: record.odometerKm,
    description: record.description,
    serviceProvider: record.serviceProvider,
    cost: record.cost,
    nextServiceDate: record.nextServiceDate
      ? toIsoDate(record.nextServiceDate)
      : null,
    nextServiceOdometerKm: record.nextServiceOdometerKm,
    notes: record.notes,
    recordedBy: record.recordedBy,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}
