import type {
  BranchStatus,
  VehicleBookingStatus,
} from '../../../../generated/prisma/enums.js';

/** A staff member as shown on bookings (names are tenant-internal). */
export interface BookingPerson {
  id: string;
  fullName: string;
}

export interface BookingBranch {
  id: string;
  name: string;
  status: BranchStatus;
}

/** The vehicle as shown on its bookings. */
export interface BookedVehicle {
  id: string;
  registrationNumber: string;
  make: string;
  model: string;
  vehicleClass: { code: string; name: string };
  homeBranchId: string | null;
}

/** Fields every booking type records through its lifecycle. */
export interface BookingRecord {
  id: string;
  tenantId: string;
  vehicleId: string;
  vehicle: BookedVehicle;
  status: VehicleBookingStatus;
  startsAt: Date;
  endsAt: Date;
  handedOverAt: Date | null;
  handoverOdometerKm: number | null;
  returnedAt: Date | null;
  returnOdometerKm: number | null;
  cancelledAt: Date | null;
  cancelReason: string | null;
  notes: string | null;
  createdBy: BookingPerson;
  handedOverBy: BookingPerson | null;
  returnedBy: BookingPerson | null;
  cancelledBy: BookingPerson | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface HandoverChange {
  handedOverAt: Date;
  handoverOdometerKm: number;
  handedOverByTenantUserId: string;
  notes?: string | null;
}

export interface ReturnChange {
  returnedAt: Date;
  returnOdometerKm: number;
  returnedByTenantUserId: string;
  notes?: string | null;
}

export interface CancelChange {
  cancelledAt: Date;
  cancelReason: string | null;
  cancelledByTenantUserId: string;
}
