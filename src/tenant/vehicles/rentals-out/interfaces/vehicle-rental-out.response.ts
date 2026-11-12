import type { RentalRateType } from '../../../../generated/prisma/enums.js';
import type { BookingBranch } from '../../availability/interfaces/booking-parties.js';
import {
  type BookingRecordResponse,
  toBookingRecordResponse,
} from '../../availability/interfaces/booking-record.response.js';
import type { RentalOutView } from '../vehicle-rentals-out.service.js';

export interface VehicleRentalOutResponse extends BookingRecordResponse {
  type: 'RENTAL_OUT';
  homeBranch: BookingBranch;
  renter: { name: string; phone: string | null; reference: string | null };
  rateType: RentalRateType;
  /** LKR, 2-decimal strings. */
  rateAmount: string;
  estimatedAmount: string | null;
  finalAmount: string | null;
  /** The rate applied to the actual period/distance (once returned). */
  computedFinalAmount: string | null;
}

export function toVehicleRentalOutResponse(
  view: RentalOutView,
): VehicleRentalOutResponse {
  const r = view.rental;
  return {
    type: 'RENTAL_OUT',
    ...toBookingRecordResponse(r, view),
    homeBranch: r.homeBranch,
    renter: {
      name: r.renterName,
      phone: r.renterPhone,
      reference: r.renterReference,
    },
    rateType: r.rateType,
    rateAmount: r.rateAmount,
    estimatedAmount: r.estimatedAmount,
    finalAmount: r.finalAmount,
    computedFinalAmount: view.computedFinalAmount,
  };
}
