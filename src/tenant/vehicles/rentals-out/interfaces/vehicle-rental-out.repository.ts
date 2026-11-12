import type {
  RentalRateType,
  VehicleBookingStatus,
} from '../../../../generated/prisma/enums.js';
import type {
  BookingBranch,
  BookingRecord,
  CancelChange,
  HandoverChange,
  ReturnChange,
} from '../../availability/interfaces/booking-parties.js';

export const VEHICLE_RENTAL_OUT_REPOSITORY = Symbol(
  'VEHICLE_RENTAL_OUT_REPOSITORY',
);

/** Renter and commercial terms (LKR amounts as 2-decimal strings). */
export interface RentalOutTerms {
  renterName: string;
  renterPhone: string | null;
  /** NIC or company registration number. */
  renterReference: string | null;
  rateType: RentalRateType;
  rateAmount: string;
  /** From the planned period; null for PER_KM. */
  estimatedAmount: string | null;
}

/** A school vehicle rented out to an outside party. */
export interface VehicleRentalOut extends BookingRecord, RentalOutTerms {
  /** The lending branch when booked. */
  homeBranch: BookingBranch;
  /** Set on return: computed from the actual period/distance, or overridden. */
  finalAmount: string | null;
}

export type NewVehicleRentalOut = RentalOutTerms & {
  tenantId: string;
  vehicleId: string;
  homeBranchId: string;
  startsAt: Date;
  endsAt: Date;
  notes: string | null;
  createdByTenantUserId: string;
};

export type RentalOutChange = Partial<
  RentalOutTerms & { startsAt: Date; endsAt: Date; notes: string | null }
>;

/** Rentals-out. Tenant-scoped; callers verify branch access. */
export interface VehicleRentalOutRepository {
  findById(tenantId: string, id: string): Promise<VehicleRentalOut | null>;
  /** Rentals booked by the branch, newest start first. */
  listForBranch(
    tenantId: string,
    homeBranchId: string,
    filter: { status?: VehicleBookingStatus },
    page: { page: number; pageSize: number },
  ): Promise<{ items: VehicleRentalOut[]; total: number }>;
  create(rental: NewVehicleRentalOut): Promise<VehicleRentalOut>;
  update(
    tenantId: string,
    id: string,
    change: RentalOutChange,
  ): Promise<VehicleRentalOut>;
  handOver(
    tenantId: string,
    id: string,
    change: HandoverChange,
  ): Promise<VehicleRentalOut>;
  markReturned(
    tenantId: string,
    id: string,
    change: ReturnChange & { finalAmount: string },
  ): Promise<VehicleRentalOut>;
  cancel(
    tenantId: string,
    id: string,
    change: CancelChange,
  ): Promise<VehicleRentalOut>;
}
