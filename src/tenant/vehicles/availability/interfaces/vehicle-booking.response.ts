import type { VehicleBookingStatus } from '../../../../generated/prisma/enums.js';
import type { BookingKind } from '../booking-period.js';
import type { BookingView } from './vehicle-booking.repository.js';

/** One entry of a vehicle's booking timeline (loan, rental-in, rental-out). */
export interface VehicleBookingResponse {
  id: string;
  type: BookingKind;
  status: VehicleBookingStatus;
  startsAt: Date;
  endsAt: Date;
  handedOverAt: Date | null;
  returnedAt: Date | null;
  cancelledAt: Date | null;
  /** The branch using the vehicle (loan, rental-in). */
  branch: { id: string; name: string } | null;
  /** Rental-out only. */
  renterName: string | null;
  overdue: boolean;
  handoverLate: boolean;
}

export function toVehicleBookingResponse(
  booking: BookingView,
): VehicleBookingResponse {
  return {
    id: booking.id,
    type: booking.kind,
    status: booking.status,
    startsAt: booking.startsAt,
    endsAt: booking.endsAt,
    handedOverAt: booking.handedOverAt,
    returnedAt: booking.returnedAt,
    cancelledAt: booking.cancelledAt,
    branch: booking.branch,
    renterName: booking.renterName,
    overdue: booking.overdue,
    handoverLate: booking.handoverLate,
  };
}
