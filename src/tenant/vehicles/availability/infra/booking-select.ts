import type { Prisma } from '../../../../generated/prisma/client.js';
import { VehicleBookingStatus } from '../../../../generated/prisma/enums.js';
import type {
  CancelChange,
  HandoverChange,
  ReturnChange,
} from '../interfaces/booking-parties.js';

const PERSON = { select: { id: true, fullName: true } } as const;

/** Columns shared by branch_vehicle_accesses and vehicle_rental_outs. */
export const BOOKING_RECORD_SELECT = {
  id: true,
  tenantId: true,
  vehicleId: true,
  vehicle: {
    select: {
      id: true,
      registrationNumber: true,
      make: true,
      model: true,
      homeBranchId: true,
      vehicleClass: { select: { code: true, name: true } },
    },
  },
  status: true,
  startsAt: true,
  endsAt: true,
  handedOverAt: true,
  handoverOdometerKm: true,
  returnedAt: true,
  returnOdometerKm: true,
  cancelledAt: true,
  cancelReason: true,
  notes: true,
  createdBy: PERSON,
  handedOverBy: PERSON,
  returnedBy: PERSON,
  cancelledBy: PERSON,
  createdAt: true,
  updatedAt: true,
} as const;

export const BRANCH_SUMMARY = {
  select: { id: true, name: true, status: true },
} as const;

export function handoverData(change: HandoverChange) {
  return {
    status: VehicleBookingStatus.ACTIVE,
    handedOverAt: change.handedOverAt,
    handoverOdometerKm: change.handoverOdometerKm,
    handedOverByTenantUserId: change.handedOverByTenantUserId,
    ...(change.notes !== undefined ? { notes: change.notes } : {}),
  };
}

export function returnData(change: ReturnChange) {
  return {
    status: VehicleBookingStatus.COMPLETED,
    returnedAt: change.returnedAt,
    returnOdometerKm: change.returnOdometerKm,
    returnedByTenantUserId: change.returnedByTenantUserId,
    ...(change.notes !== undefined ? { notes: change.notes } : {}),
  };
}

export function cancelData(change: CancelChange) {
  return {
    status: VehicleBookingStatus.CANCELLED,
    cancelledAt: change.cancelledAt,
    cancelReason: change.cancelReason,
    cancelledByTenantUserId: change.cancelledByTenantUserId,
  };
}

export const NEWEST_START_FIRST = [
  { startsAt: 'desc' },
  { id: 'desc' },
] as const satisfies Prisma.BranchVehicleAccessOrderByWithRelationInput[];
