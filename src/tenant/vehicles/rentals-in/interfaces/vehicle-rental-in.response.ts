import type { RentalRateType } from '../../../../generated/prisma/enums.js';
import type { BookingBranch } from '../../availability/interfaces/booking-parties.js';
import {
  type BookingRecordResponse,
  toBookingRecordResponse,
} from '../../availability/interfaces/booking-record.response.js';
import type { RentalInView } from '../vehicle-rentals-in.service.js';

export interface VehicleRentalInResponse extends BookingRecordResponse {
  type: 'RENTAL_IN';
  /** The renting branch. */
  branch: BookingBranch;
  provider: { name: string; contact: string | null };
  rateType: RentalRateType;
  /** LKR, 2-decimal strings. */
  rateAmount: string;
  estimatedAmount: string | null;
  finalAmount: string | null;
  /** The rate applied to the actual period/distance (once returned). */
  computedFinalAmount: string | null;
}

export function toVehicleRentalInResponse(
  view: RentalInView,
): VehicleRentalInResponse {
  const r = view.rental;
  return {
    type: 'RENTAL_IN',
    ...toBookingRecordResponse(r, view),
    branch: r.branch,
    provider: { name: r.provider, contact: r.providerContact },
    rateType: r.rateType,
    rateAmount: r.rateAmount,
    estimatedAmount: r.estimatedAmount,
    finalAmount: r.finalAmount,
    computedFinalAmount: view.computedFinalAmount,
  };
}
