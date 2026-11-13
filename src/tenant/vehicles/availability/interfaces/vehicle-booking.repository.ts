import type { VehicleBookingStatus } from '../../../../generated/prisma/enums.js';
import type { BookingFlags, OpenBooking } from '../booking-period.js';

export const VEHICLE_BOOKING_REPOSITORY = Symbol('VEHICLE_BOOKING_REPOSITORY');

/** Any booking of a vehicle (loan, rental-in or rental-out), summarised. */
export interface VehicleBooking extends OpenBooking {
  vehicleId: string;
  returnedAt: Date | null;
  cancelledAt: Date | null;
  /** The branch using the vehicle (loans, rental-in). */
  branch: { id: string; name: string } | null;
  /** Rental-out only. */
  renterName: string | null;
}

/** A booking with its overdue/late flags (computed at read time). */
export type BookingView = VehicleBooking & BookingFlags;

/**
 * Bookings across branch_vehicle_accesses and vehicle_rental_outs: the
 * single read model for availability. Tenant-scoped; callers have already
 * verified access to the vehicle.
 */
export interface VehicleBookingRepository {
  /** SCHEDULED and ACTIVE bookings of the vehicles, by start. */
  openForVehicles(
    tenantId: string,
    vehicleIds: string[],
  ): Promise<VehicleBooking[]>;
  /** Branches that have (or had) the vehicle on a handed-over rental-in. */
  rentalInBranchIds(tenantId: string, vehicleId: string): Promise<string[]>;
  /** Every booking of the vehicle, newest start first. */
  listForVehicle(
    tenantId: string,
    vehicleId: string,
    filter: { status?: VehicleBookingStatus },
    page: { page: number; pageSize: number },
  ): Promise<{ items: VehicleBooking[]; total: number }>;
}
