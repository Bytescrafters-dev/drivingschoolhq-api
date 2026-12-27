import type {
  BranchStatus,
  OdometerSource,
  TransmissionType,
  VehicleOwnershipType,
  VehicleStatus,
} from '../../../generated/prisma/enums.js';

export const VEHICLE_REPOSITORY = Symbol('VEHICLE_REPOSITORY');

export interface VehicleBranch {
  id: string;
  name: string;
  status: BranchStatus;
}

/** Revenue licence and insurance (calendar dates at UTC midnight). */
export interface VehicleCompliance {
  revenueLicenceNumber: string | null;
  revenueLicenceExpiresOn: Date | null;
  insuranceProvider: string | null;
  insurancePolicyNumber: string | null;
  insuranceExpiresOn: Date | null;
}

export interface VehicleDetails extends VehicleCompliance {
  registrationNumber: string;
  vehicleClassId: string;
  make: string;
  model: string;
  year: number | null;
  transmission: TransmissionType | null;
  hasDualControls: boolean;
}

export interface Vehicle extends VehicleDetails {
  id: string;
  tenantId: string;
  ownershipType: VehicleOwnershipType;
  homeBranchId: string | null;
  homeBranch: VehicleBranch | null;
  status: VehicleStatus;
  retiredAt: Date | null;
  currentOdometerKm: number | null;
  createdByTenantUserId: string;
  createdAt: Date;
  updatedAt: Date;
}

export type NewVehicle = VehicleDetails & {
  tenantId: string;
  ownershipType: VehicleOwnershipType;
  homeBranchId: string | null;
  createdByTenantUserId: string;
};

/**
 * OWN: home vehicles of the branch; BORROWED: on an active loan to it;
 * RENTED_IN: outside vehicles on an active rental to it.
 */
export type VehicleHolding = 'OWN' | 'BORROWED' | 'RENTED_IN';

export interface VehicleListFilter {
  holding?: VehicleHolding;
  status?: VehicleStatus;
  vehicleClassId?: string;
  /** Case-insensitive match on registration number, make or model. */
  search?: string;
  /** Only these vehicles (a training-certificate filter resolved them). */
  ids?: string[];
  /** School vehicles with no (non-voided) training certificate. */
  withoutTrainingCertificate?: boolean;
}

export interface OdometerReading {
  id: string;
  tenantId: string;
  vehicleId: string;
  readingKm: number;
  recordedAt: Date;
  sourceType: OdometerSource;
  sourceId: string | null;
  recordedByTenantUserId: string | null;
  /** Who recorded it (staff names are tenant-internal). */
  recordedBy: { id: string; fullName: string } | null;
  notes: string | null;
  createdAt: Date;
}

export type NewOdometerReading = Omit<
  OdometerReading,
  'id' | 'createdAt' | 'recordedBy'
>;

/** Vehicles per class (for list filters). */
export interface VehicleClassCount {
  vehicleClassId: string;
  count: number;
}

/**
 * Vehicles and odometer history. Every operation is tenant-scoped; callers
 * have already verified the actor's access to the vehicle's branch.
 */
export interface VehicleRepository {
  /**
   * Vehicles whose home branch is `branchId`, on an active loan to it, or
   * rented in by it (per `filter.holding`; all by default), by registration.
   */
  listForBranch(
    tenantId: string,
    branchId: string,
    filter: VehicleListFilter,
    page: { page: number; pageSize: number },
  ): Promise<{ items: Vehicle[]; total: number }>;
  findById(tenantId: string, id: string): Promise<Vehicle | null>;
  findByIds(tenantId: string, ids: string[]): Promise<Vehicle[]>;
  /**
   * Vehicles of the class (retired ones excluded) that are the branch's own
   * or have an open loan/rental to it, by registration. Whether each is free
   * for a period is the availability service's job.
   */
  candidatesForClass(
    tenantId: string,
    branchId: string,
    vehicleClassId: string,
  ): Promise<Vehicle[]>;
  /** By canonical registration number (unique per tenant). */
  findByRegistration(
    tenantId: string,
    registrationNumber: string,
  ): Promise<Vehicle | null>;
  /** EXTERNAL vehicles whose registration, make or model match, by registration. */
  searchExternal(
    tenantId: string,
    search: string | undefined,
    limit: number,
  ): Promise<Vehicle[]>;
  /** Locks the vehicle row (FOR UPDATE) and returns it. */
  lockById(tenantId: string, id: string): Promise<Vehicle | null>;
  /** Vehicle counts per class for the branch, ignoring any class filter. */
  classCountsForBranch(
    tenantId: string,
    branchId: string,
    filter: Omit<VehicleListFilter, 'vehicleClassId'>,
  ): Promise<VehicleClassCount[]>;
  /** Non-retired TENANT_OWNED vehicles: the MAX_VEHICLES count. */
  countFleet(tenantId: string): Promise<number>;
  /** Throws VEHICLE_REGISTRATION_TAKEN on a duplicate registration. */
  create(vehicle: NewVehicle): Promise<Vehicle>;
  /** Throws VEHICLE_REGISTRATION_TAKEN on a duplicate registration. */
  update(
    tenantId: string,
    id: string,
    change: Partial<VehicleDetails>,
  ): Promise<Vehicle>;
  setStatus(
    tenantId: string,
    id: string,
    status: VehicleStatus,
    retiredAt: Date | null,
  ): Promise<Vehicle>;
  setHomeBranch(
    tenantId: string,
    id: string,
    branchId: string,
  ): Promise<Vehicle>;
  /** Inserts a reading and makes it the vehicle's current odometer. */
  recordOdometer(reading: NewOdometerReading): Promise<OdometerReading>;
  latestOdometerReading(
    tenantId: string,
    vehicleId: string,
  ): Promise<OdometerReading | null>;
  /** Newest first. */
  listOdometerReadings(
    tenantId: string,
    vehicleId: string,
    page: { page: number; pageSize: number },
  ): Promise<{ items: OdometerReading[]; total: number }>;
}
