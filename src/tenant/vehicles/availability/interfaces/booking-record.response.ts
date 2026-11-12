import type { VehicleBookingStatus } from '../../../../generated/prisma/enums.js';
import type { BookingFlags } from '../booking-period.js';
import type { BookingPerson, BookingRecord } from './booking-parties.js';

/** Response fields every booking type shares. */
export interface BookingRecordResponse {
  id: string;
  vehicle: {
    id: string;
    registrationNumber: string;
    make: string;
    model: string;
    vehicleClass: { code: string; name: string };
  };
  status: VehicleBookingStatus;
  startsAt: Date;
  endsAt: Date;
  handedOverAt: Date | null;
  handoverOdometerKm: number | null;
  returnedAt: Date | null;
  returnOdometerKm: number | null;
  /** Return − handover km, once returned. */
  distanceKm: number | null;
  cancelledAt: Date | null;
  cancelReason: string | null;
  notes: string | null;
  overdue: boolean;
  handoverLate: boolean;
  createdBy: BookingPerson;
  handedOverBy: BookingPerson | null;
  returnedBy: BookingPerson | null;
  cancelledBy: BookingPerson | null;
  canManage: boolean;
  canOperate: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export function toBookingRecordResponse(
  record: BookingRecord,
  view: BookingFlags & {
    distanceKm: number | null;
    canManage: boolean;
    canOperate: boolean;
  },
): BookingRecordResponse {
  return {
    id: record.id,
    vehicle: {
      id: record.vehicle.id,
      registrationNumber: record.vehicle.registrationNumber,
      make: record.vehicle.make,
      model: record.vehicle.model,
      vehicleClass: record.vehicle.vehicleClass,
    },
    status: record.status,
    startsAt: record.startsAt,
    endsAt: record.endsAt,
    handedOverAt: record.handedOverAt,
    handoverOdometerKm: record.handoverOdometerKm,
    returnedAt: record.returnedAt,
    returnOdometerKm: record.returnOdometerKm,
    distanceKm: view.distanceKm,
    cancelledAt: record.cancelledAt,
    cancelReason: record.cancelReason,
    notes: record.notes,
    overdue: view.overdue,
    handoverLate: view.handoverLate,
    createdBy: record.createdBy,
    handedOverBy: record.handedOverBy,
    returnedBy: record.returnedBy,
    cancelledBy: record.cancelledBy,
    canManage: view.canManage,
    canOperate: view.canOperate,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

/** Return − handover km once both are known. */
export function distanceOf(record: {
  handoverOdometerKm: number | null;
  returnOdometerKm: number | null;
}): number | null {
  return record.returnOdometerKm !== null && record.handoverOdometerKm !== null
    ? record.returnOdometerKm - record.handoverOdometerKm
    : null;
}
