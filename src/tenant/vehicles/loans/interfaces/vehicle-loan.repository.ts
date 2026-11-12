import type { VehicleBookingStatus } from '../../../../generated/prisma/enums.js';
import type {
  BookingBranch,
  BookingRecord,
  CancelChange,
  HandoverChange,
  ReturnChange,
} from '../../availability/interfaces/booking-parties.js';

export const VEHICLE_LOAN_REPOSITORY = Symbol('VEHICLE_LOAN_REPOSITORY');

/** A school vehicle temporarily used by another branch (INTERNAL_LOAN). */
export interface VehicleLoan extends BookingRecord {
  lenderBranch: BookingBranch;
  borrowerBranch: BookingBranch;
}

export interface NewVehicleLoan {
  tenantId: string;
  vehicleId: string;
  lenderBranchId: string;
  branchId: string;
  startsAt: Date;
  endsAt: Date;
  notes: string | null;
  createdByTenantUserId: string;
}

export type LoanChange = Partial<{
  startsAt: Date;
  endsAt: Date;
  notes: string | null;
}>;

export interface LoanListFilter {
  /** OUT: lent by the branch; IN: borrowed by it; both by default. */
  direction?: 'IN' | 'OUT';
  status?: VehicleBookingStatus;
}

/**
 * Internal loans (branch_vehicle_accesses rows of type INTERNAL_LOAN).
 * Tenant-scoped; callers verify branch access.
 */
export interface VehicleLoanRepository {
  findById(tenantId: string, id: string): Promise<VehicleLoan | null>;
  /** Newest start first. */
  listForBranch(
    tenantId: string,
    branchId: string,
    filter: LoanListFilter,
    page: { page: number; pageSize: number },
  ): Promise<{ items: VehicleLoan[]; total: number }>;
  create(loan: NewVehicleLoan): Promise<VehicleLoan>;
  update(
    tenantId: string,
    id: string,
    change: LoanChange,
  ): Promise<VehicleLoan>;
  handOver(
    tenantId: string,
    id: string,
    change: HandoverChange,
  ): Promise<VehicleLoan>;
  markReturned(
    tenantId: string,
    id: string,
    change: ReturnChange,
  ): Promise<VehicleLoan>;
  cancel(
    tenantId: string,
    id: string,
    change: CancelChange,
  ): Promise<VehicleLoan>;
}
