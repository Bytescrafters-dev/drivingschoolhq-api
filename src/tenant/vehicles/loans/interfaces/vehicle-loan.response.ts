import {
  type BookingRecordResponse,
  toBookingRecordResponse,
} from '../../availability/interfaces/booking-record.response.js';
import type { BookingBranch } from '../../availability/interfaces/booking-parties.js';
import type { LoanView } from '../vehicle-loans.service.js';

export interface VehicleLoanResponse extends BookingRecordResponse {
  type: 'INTERNAL_LOAN';
  lenderBranch: BookingBranch;
  borrowerBranch: BookingBranch;
}

export function toVehicleLoanResponse(view: LoanView): VehicleLoanResponse {
  return {
    type: 'INTERNAL_LOAN',
    ...toBookingRecordResponse(view.loan, view),
    lenderBranch: view.loan.lenderBranch,
    borrowerBranch: view.loan.borrowerBranch,
  };
}
