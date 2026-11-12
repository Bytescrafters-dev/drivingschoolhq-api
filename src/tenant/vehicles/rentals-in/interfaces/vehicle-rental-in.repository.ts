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

export const VEHICLE_RENTAL_IN_REPOSITORY = Symbol(
  'VEHICLE_RENTAL_IN_REPOSITORY',
);

/** Provider and commercial terms (LKR amounts as 2-decimal strings). */
export interface RentalInTerms {
  provider: string;
  providerContact: string | null;
  rateType: RentalRateType;
  rateAmount: string;
  /** From the planned period; null for PER_KM. */
  estimatedAmount: string | null;
}

/** An outside vehicle rented by a branch (RENTAL_IN). */
export interface VehicleRentalIn extends BookingRecord, RentalInTerms {
  /** The renting branch. */
  branch: BookingBranch;
  /** Set on return: computed from the actual period/distance, or overridden. */
  finalAmount: string | null;
}

export type NewVehicleRentalIn = RentalInTerms & {
  tenantId: string;
  vehicleId: string;
  branchId: string;
  startsAt: Date;
  endsAt: Date;
  notes: string | null;
  createdByTenantUserId: string;
};

export type RentalInChange = Partial<
  RentalInTerms & { startsAt: Date; endsAt: Date; notes: string | null }
>;

/**
 * Rentals-in (branch_vehicle_accesses rows of type RENTAL_IN).
 * Tenant-scoped; callers verify branch access.
 */
export interface VehicleRentalInRepository {
  findById(tenantId: string, id: string): Promise<VehicleRentalIn | null>;
  /** Rentals of the branch, newest start first. */
  listForBranch(
    tenantId: string,
    branchId: string,
    filter: { status?: VehicleBookingStatus },
    page: { page: number; pageSize: number },
  ): Promise<{ items: VehicleRentalIn[]; total: number }>;
  create(rental: NewVehicleRentalIn): Promise<VehicleRentalIn>;
  update(
    tenantId: string,
    id: string,
    change: RentalInChange,
  ): Promise<VehicleRentalIn>;
  handOver(
    tenantId: string,
    id: string,
    change: HandoverChange,
  ): Promise<VehicleRentalIn>;
  markReturned(
    tenantId: string,
    id: string,
    change: ReturnChange & { finalAmount: string },
  ): Promise<VehicleRentalIn>;
  cancel(
    tenantId: string,
    id: string,
    change: CancelChange,
  ): Promise<VehicleRentalIn>;
}
