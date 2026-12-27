import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../common/clock/clock.js';
import { AppError } from '../../common/errors/app-error.js';
import type { RequestMeta } from '../../common/http/request-meta.js';
import {
  businessToday,
  parseIsoDate,
  toIsoDate,
} from '../../common/time/calendar-date.js';
import {
  BranchStatus,
  OdometerSource,
  VehicleAccessType,
  VehicleBookingStatus,
  PlanLimitCode,
  type TransmissionType,
  VehicleOwnershipType,
  VehicleStatus,
} from '../../generated/prisma/enums.js';
import { TenantEntitlementsService } from '../../platform/entitlements/tenant-entitlements.service.js';
import { TransactionManager } from '../../prisma/transaction-manager.js';
import type { VehicleClass } from '../../reference-data/vehicle-classes/interfaces/vehicle-class.repository.js';
import { VehicleClassCatalogService } from '../../reference-data/vehicle-classes/vehicle-class-catalog.service.js';
import {
  TenantAuditAction,
  TenantAuditTarget,
} from '../audit/common/tenant-audit-action.js';
import { TenantAuditService } from '../audit/tenant-audit.service.js';
import type { AuthenticatedTenantUser } from '../auth/interfaces/authenticated-tenant-user.js';
import { viewerOf } from '../branches/branch-access.service.js';
import {
  BRANCH_REPOSITORY,
  type Branch,
  type BranchRepository,
} from '../branches/interfaces/branch.repository.js';
import type { WorkingBranch } from '../branches/interfaces/working-branch.js';
import { BranchCapabilityService } from '../branches/profile/branch-capability.service.js';
import {
  BRANCH_PROFILE_REPOSITORY,
  type BranchProfileRepository,
} from '../branches/profile/interfaces/branch-profile.repository.js';
import {
  TENANT_CONTEXT_REPOSITORY,
  type TenantContextRepository,
} from '../context/interfaces/tenant-context.repository.js';
import { TenantPermission } from '../permissions/tenant-permission.js';
import { tenantRoleHasPermissions } from '../permissions/tenant-role-permissions.js';
import {
  currentHolder,
  holdingBranchId,
  nextScheduled,
  bookingFlags,
} from './availability/booking-period.js';
import type {
  BookingView,
  VehicleBooking,
} from './availability/interfaces/vehicle-booking.repository.js';
import { VehicleAvailabilityService } from './availability/vehicle-availability.service.js';
import {
  type NewOdometerReading,
  type OdometerReading,
  VEHICLE_REPOSITORY,
  type Vehicle,
  type VehicleDetails,
  type VehicleHolding,
  type VehicleListFilter,
  type VehicleRepository,
} from './interfaces/vehicle.repository.js';
import {
  MAINTENANCE_REPOSITORY,
  type MaintenanceRepository,
} from './maintenance/interfaces/maintenance.repository.js';
import {
  type ServiceStatus,
  serviceStatus,
} from './maintenance/service-plan.js';
import { assertNotInFuture } from './odometer-rules.js';
import {
  type CertificateSummary,
  certificateSummary,
  type TrainingCertificateStatus,
} from './training-certificates/domain/certificate-status.js';
import {
  TRAINING_CERTIFICATE_REPOSITORY,
  type TrainingCertificate,
  type TrainingCertificateRepository,
} from './training-certificates/interfaces/training-certificate.repository.js';
import { parseRegistrationNumber } from './registration-number.js';
import { VehicleOdometerService } from './vehicle-odometer.service.js';
import {
  evaluateVehicleReadiness,
  type VehicleReadiness,
} from './vehicle-readiness.js';

/** Vehicle fields as received (class as a code, dates as YYYY-MM-DD). */
export interface VehicleInput {
  registrationNumber: string;
  vehicleClass: string;
  make: string;
  model: string;
  year?: number | null;
  transmission?: TransmissionType | null;
  hasDualControls?: boolean;
  revenueLicenceNumber?: string | null;
  revenueLicenceExpiresOn?: string | null;
  insuranceProvider?: string | null;
  insurancePolicyNumber?: string | null;
  insuranceExpiresOn?: string | null;
}

export interface NewVehicleInput extends VehicleInput {
  initialOdometerKm?: number;
}

export type VehicleChangeInput = Partial<VehicleInput>;

export interface OdometerInput {
  readingKm: number;
  /** ISO date-time; defaults to now. */
  recordedAt?: string;
  notes?: string;
}

/** A vehicle as seen by a particular actor. */
export interface VehicleView {
  vehicle: Vehicle;
  vehicleClass: VehicleClass;
  readiness: VehicleReadiness;
  /** Against the service plan from maintenance records (null: no plan). */
  service: ServiceStatus | null;
  /**
   * The DMT training vehicle certificate as recorded (informational only;
   * null for outside vehicles, which never hold one).
   */
  trainingCertificate: CertificateSummary<TrainingCertificate> | null;
  /**
   * May record, renew or correct training certificates: home staff with
   * VEHICLES_OPERATE, a school vehicle, not retired, home branch ACTIVE.
   */
  canRecordTrainingCertificate: boolean;
  /** May void one: as above, with VEHICLES_MANAGE. */
  canVoidTrainingCertificate: boolean;
  /** The booking that has the vehicle away from home right now. */
  usage: BookingView | null;
  /** The earliest SCHEDULED loan/rental. */
  nextBooking: BookingView | null;
  /**
   * HOME: the actor works in the home branch (full control). BORROWER: only
   * in a branch with an open loan of it (view; odometer and status while the
   * loan is active). RENTER: an outside vehicle, seen by staff of a branch
   * that rents (or rented) it.
   */
  viewerAccess: 'HOME' | 'BORROWER' | 'RENTER';
  /**
   * HOME: may edit details, set status and record odometer readings.
   * BORROWER: may set status and record odometer readings.
   * RENTER: during an open rental-in, may edit details and compliance, set
   * status and record readings/corrections.
   */
  canOperate: boolean;
  /** May retire, reactivate or transfer it, and book loans/rentals. */
  canManage: boolean;
}

/** A class present in a branch's fleet, with its vehicle count. */
export interface VehicleClassFacet {
  vehicleClass: VehicleClass;
  count: number;
}

/** Selectable statuses; RETIRED goes through retire/reactivate. */
export type OperationalStatus = Exclude<VehicleStatus, 'RETIRED'>;

/**
 * The school's own fleet (TENANT_OWNED vehicles; external vehicles arrive
 * with rental-in). Invariants:
 * - one record per physical vehicle: registration numbers are canonical and
 *   unique per tenant; temporary use never moves the home branch;
 * - the vehicle class is offered by the home branch when the vehicle is
 *   registered, reclassified or transferred (later offering changes only
 *   flag it, nothing is removed);
 * - non-retired TENANT_OWNED vehicles never exceed MAX_VEHICLES when one is
 *   registered or reactivated; retiring frees a seat; downgrades retire
 *   nothing;
 * - the odometer never moves backwards except through an audited correction,
 *   and the current snapshot always equals the latest accepted reading.
 * Access follows the home branch: actors see and change only vehicles of
 * branches they can work in. Staff of a branch with an open loan of the
 * vehicle also see it, and while the loan is active may set its status and
 * record odometer readings; everything else stays with the home branch.
 * Retiring or transferring waits until no loan/rental is open. Outside
 * (EXTERNAL) vehicles come from rentals-in: staff of branches that rent(ed)
 * them see them; during an open rental the renting branch may edit them;
 * they never get maintenance, loans, rentals-out, retire or transfer.
 * Lock order: tenant → vehicle → branch.
 */
@Injectable()
export class VehiclesService {
  constructor(
    @Inject(VEHICLE_REPOSITORY) private readonly vehicles: VehicleRepository,
    @Inject(BRANCH_REPOSITORY) private readonly branches: BranchRepository,
    @Inject(BRANCH_PROFILE_REPOSITORY)
    private readonly branchProfiles: BranchProfileRepository,
    @Inject(MAINTENANCE_REPOSITORY)
    private readonly maintenance: MaintenanceRepository,
    @Inject(TRAINING_CERTIFICATE_REPOSITORY)
    private readonly certificates: TrainingCertificateRepository,
    @Inject(TENANT_CONTEXT_REPOSITORY)
    private readonly tenants: TenantContextRepository,
    private readonly branchCapability: BranchCapabilityService,
    private readonly catalog: VehicleClassCatalogService,
    private readonly entitlements: TenantEntitlementsService,
    private readonly availability: VehicleAvailabilityService,
    private readonly odometer: VehicleOdometerService,
    private readonly audit: TenantAuditService,
    private readonly tx: TransactionManager,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /**
   * Vehicles of the working branch: its own (home) vehicles and those on an
   * active loan to it (`holding` narrows to one of them).
   */
  async list(
    actor: AuthenticatedTenantUser,
    branch: WorkingBranch,
    filter: VehicleListFilter & {
      vehicleClass?: string;
      holding?: VehicleHolding;
      certificateStatus?: TrainingCertificateStatus;
      /** YYYY-MM-DD: the effective certificate expires on or before it. */
      certificateExpiresBy?: string;
    },
    page: { page: number; pageSize: number },
  ): Promise<{
    items: VehicleView[];
    total: number;
    classes: VehicleClassFacet[];
  }> {
    const {
      vehicleClass,
      vehicleClassId: _ignored,
      ids: _ids,
      withoutTrainingCertificate: _without,
      certificateStatus,
      certificateExpiresBy,
      ...plain
    } = filter;
    // One business date for the filter and the statuses shown.
    const now = this.clock.now();
    const rest: Omit<VehicleListFilter, 'vehicleClassId'> = {
      ...plain,
      ...(await this.certificateFilter(
        actor.tenantId,
        businessToday(now),
        certificateStatus,
        certificateExpiresBy,
      )),
    };
    const vehicleClassId = vehicleClass
      ? (await this.catalog.resolveCodes([vehicleClass]))[0]!.id
      : undefined;
    const [{ items, total }, counts, catalog] = await Promise.all([
      this.vehicles.listForBranch(
        actor.tenantId,
        branch.id,
        { ...rest, vehicleClassId },
        page,
      ),
      this.vehicles.classCountsForBranch(actor.tenantId, branch.id, rest),
      this.catalog.list(),
    ]);
    const countById = new Map(counts.map((c) => [c.vehicleClassId, c.count]));
    return {
      items: await this.views(actor, items, branch.id, now),
      total,
      // Every class present in the branch's fleet (status/search applied,
      // class filter and paging ignored), in DMT order.
      classes: catalog
        .filter((c) => countById.has(c.id))
        .map((c) => ({ vehicleClass: c, count: countById.get(c.id)! })),
    };
  }

  /**
   * Outside vehicles of the school matching `search` (for reuse when a
   * branch rents one again). School-wide: any branch may rent them.
   */
  async searchExternal(
    actor: AuthenticatedTenantUser,
    search: string | undefined,
  ): Promise<{ vehicle: Vehicle; vehicleClass: VehicleClass }[]> {
    const [found, classes] = await Promise.all([
      this.vehicles.searchExternal(actor.tenantId, search, 20),
      this.catalog.list(),
    ]);
    return found.map((vehicle) => ({
      vehicle,
      vehicleClass: classes.find((c) => c.id === vehicle.vehicleClassId)!,
    }));
  }

  async get(actor: AuthenticatedTenantUser, id: string): Promise<VehicleView> {
    return this.view(actor, await this.findVisible(actor, id));
  }

  /** Registers a TENANT_OWNED vehicle whose home branch is the working branch. */
  async create(
    actor: AuthenticatedTenantUser,
    branch: WorkingBranch,
    input: NewVehicleInput,
    meta: RequestMeta,
  ): Promise<VehicleView> {
    const details = await this.parseDetails(input);
    return this.tx.run(async () => {
      await this.lockTenant(actor.tenantId);
      const existing = await this.vehicles.findByRegistration(
        actor.tenantId,
        details.registrationNumber,
      );
      if (existing?.ownershipType === VehicleOwnershipType.EXTERNAL) {
        throw new AppError(
          'CONFLICT',
          'REGISTRATION_IS_RENTED_VEHICLE',
          'This registration number belongs to a vehicle the school rents in',
        );
      }
      const home = await this.lockActiveBranch(actor, branch.id);
      await this.assertOffered(actor.tenantId, home.id, details.vehicleClassId);
      await this.entitlements.assertCanAdd(
        actor.tenantId,
        PlanLimitCode.MAX_VEHICLES,
        await this.vehicles.countFleet(actor.tenantId),
      );
      let vehicle = await this.vehicles.create({
        ...details,
        tenantId: actor.tenantId,
        ownershipType: VehicleOwnershipType.TENANT_OWNED,
        homeBranchId: home.id,
        createdByTenantUserId: actor.id,
      });
      if (input.initialOdometerKm !== undefined) {
        await this.vehicles.recordOdometer({
          tenantId: actor.tenantId,
          vehicleId: vehicle.id,
          readingKm: input.initialOdometerKm,
          recordedAt: this.clock.now(),
          sourceType: OdometerSource.INITIAL,
          sourceId: null,
          recordedByTenantUserId: actor.id,
          notes: null,
        });
        vehicle = (await this.vehicles.findById(actor.tenantId, vehicle.id))!;
      }
      await this.audited(
        actor,
        vehicle,
        TenantAuditAction.VEHICLE_CREATED,
        meta,
        {
          ...detailMetadata(vehicle),
          initialOdometerKm: vehicle.currentOdometerKm,
        },
      );
      return this.view(actor, vehicle);
    });
  }

  /**
   * Details, compliance and class; the class must be offered at home (an
   * outside vehicle: by the branches renting it).
   */
  async update(
    actor: AuthenticatedTenantUser,
    id: string,
    input: VehicleChangeInput,
    meta: RequestMeta,
  ): Promise<VehicleView> {
    const change = await this.parseChange(input);
    return this.tx.run(async () => {
      const { vehicle, classBranchIds } = await this.lockEditable(actor, id);
      if (
        change.vehicleClassId &&
        change.vehicleClassId !== vehicle.vehicleClassId
      ) {
        for (const branchId of classBranchIds) {
          await this.assertOffered(
            actor.tenantId,
            branchId,
            change.vehicleClassId,
          );
        }
      }
      const before = detailMetadata(vehicle);
      const after = detailMetadata({ ...vehicle, ...change });
      const changes = diff(before, after);
      if (Object.keys(changes).length === 0) return this.view(actor, vehicle);
      const updated = await this.vehicles.update(actor.tenantId, id, change);
      await this.audited(
        actor,
        updated,
        TenantAuditAction.VEHICLE_UPDATED,
        meta,
        {
          changes,
        },
      );
      return this.view(actor, updated);
    });
  }

  async setStatus(
    actor: AuthenticatedTenantUser,
    id: string,
    status: OperationalStatus,
    meta: RequestMeta,
  ): Promise<VehicleView> {
    return this.tx.run(async () => {
      const vehicle = await this.lockOperable(actor, id);
      if (vehicle.status === status) return this.view(actor, vehicle);
      await this.availability.assertNotInTraining(actor.tenantId, id);
      const updated = await this.vehicles.setStatus(
        actor.tenantId,
        id,
        status,
        null,
      );
      await this.audited(
        actor,
        updated,
        TenantAuditAction.VEHICLE_STATUS_CHANGED,
        meta,
        { from: vehicle.status, to: status },
      );
      return this.view(actor, updated);
    });
  }

  /** Takes the vehicle out of the fleet; frees a MAX_VEHICLES seat. */
  async retire(
    actor: AuthenticatedTenantUser,
    id: string,
    meta: RequestMeta,
  ): Promise<VehicleView> {
    return this.tx.run(async () => {
      const vehicle = await this.lockOwned(actor, id);
      if (vehicle.status === VehicleStatus.RETIRED) {
        throw new AppError(
          'CONFLICT',
          'VEHICLE_ALREADY_RETIRED',
          'This vehicle is already retired',
        );
      }
      await this.availability.assertNoOpenBookings(actor.tenantId, id);
      await this.availability.assertNoTraining(actor.tenantId, id);
      const updated = await this.vehicles.setStatus(
        actor.tenantId,
        id,
        VehicleStatus.RETIRED,
        this.clock.now(),
      );
      await this.audited(
        actor,
        updated,
        TenantAuditAction.VEHICLE_RETIRED,
        meta,
        {
          previousStatus: vehicle.status,
        },
      );
      return this.view(actor, updated);
    });
  }

  /** Back to ACTIVE; needs a free MAX_VEHICLES seat and an ACTIVE home branch. */
  async reactivate(
    actor: AuthenticatedTenantUser,
    id: string,
    meta: RequestMeta,
  ): Promise<VehicleView> {
    return this.tx.run(async () => {
      await this.lockTenant(actor.tenantId);
      const vehicle = await this.lockOwned(actor, id);
      if (vehicle.status !== VehicleStatus.RETIRED) {
        throw new AppError(
          'CONFLICT',
          'VEHICLE_NOT_RETIRED',
          'Only retired vehicles can be reactivated',
        );
      }
      assertBranchActive(vehicle.homeBranch);
      await this.entitlements.assertCanAdd(
        actor.tenantId,
        PlanLimitCode.MAX_VEHICLES,
        await this.vehicles.countFleet(actor.tenantId),
      );
      const updated = await this.vehicles.setStatus(
        actor.tenantId,
        id,
        VehicleStatus.ACTIVE,
        null,
      );
      await this.audited(
        actor,
        updated,
        TenantAuditAction.VEHICLE_REACTIVATED,
        meta,
        {},
      );
      return this.view(actor, updated);
    });
  }

  /** Permanently moves the vehicle to another branch the actor works in. */
  async transfer(
    actor: AuthenticatedTenantUser,
    id: string,
    branchId: string,
    meta: RequestMeta,
  ): Promise<VehicleView> {
    return this.tx.run(async () => {
      const vehicle = await this.lockWorkable(actor, id);
      if (vehicle.homeBranchId === branchId) {
        throw new AppError(
          'CONFLICT',
          'VEHICLE_ALREADY_IN_BRANCH',
          'The vehicle is already registered to this branch',
        );
      }
      await this.availability.assertNoOpenBookings(actor.tenantId, id);
      await this.availability.assertNoTraining(actor.tenantId, id);
      const target = await this.lockActiveBranch(actor, branchId);
      await this.assertOffered(
        actor.tenantId,
        target.id,
        vehicle.vehicleClassId,
      );
      const updated = await this.vehicles.setHomeBranch(
        actor.tenantId,
        id,
        target.id,
      );
      await this.audited(
        actor,
        updated,
        TenantAuditAction.VEHICLE_TRANSFERRED,
        meta,
        {
          fromBranchId: vehicle.homeBranchId,
          fromBranchName: vehicle.homeBranch?.name ?? null,
          toBranchId: target.id,
          toBranchName: target.name,
        },
      );
      return this.view(actor, updated);
    });
  }

  /** A new reading: never below the current one, never out of order. */
  async recordOdometer(
    actor: AuthenticatedTenantUser,
    id: string,
    input: OdometerInput,
    meta: RequestMeta,
  ): Promise<VehicleView> {
    const now = this.clock.now();
    const recordedAt = input.recordedAt ? new Date(input.recordedAt) : now;
    assertOdometerNotInFuture(recordedAt, now);
    return this.tx.run(async () => {
      const vehicle = await this.lockOperable(actor, id);
      const current = vehicle.currentOdometerKm;
      const reading = await this.recordReading(vehicle, {
        readingKm: input.readingKm,
        recordedAt,
        sourceType: OdometerSource.MANUAL,
        sourceId: null,
        recordedByTenantUserId: actor.id,
        notes: input.notes ?? null,
      });
      await this.audited(
        actor,
        vehicle,
        TenantAuditAction.VEHICLE_ODOMETER_RECORDED,
        meta,
        { readingId: reading.id, from: current, to: reading.readingKm },
      );
      return this.view(actor, await this.reload(vehicle));
    });
  }

  /** Fixes a wrong reading; may go lower. History is kept; audited. */
  async correctOdometer(
    actor: AuthenticatedTenantUser,
    id: string,
    input: { readingKm: number; notes: string },
    meta: RequestMeta,
  ): Promise<VehicleView> {
    return this.tx.run(async () => {
      const { vehicle } = await this.lockEditable(actor, id);
      if (vehicle.currentOdometerKm === input.readingKm) {
        return this.view(actor, vehicle);
      }
      const reading = await this.vehicles.recordOdometer({
        tenantId: actor.tenantId,
        vehicleId: id,
        readingKm: input.readingKm,
        recordedAt: this.clock.now(),
        sourceType: OdometerSource.CORRECTION,
        sourceId: null,
        recordedByTenantUserId: actor.id,
        notes: input.notes,
      });
      await this.audited(
        actor,
        vehicle,
        TenantAuditAction.VEHICLE_ODOMETER_CORRECTED,
        meta,
        {
          readingId: reading.id,
          from: vehicle.currentOdometerKm,
          to: reading.readingKm,
          notes: input.notes,
        },
      );
      return this.view(actor, await this.reload(vehicle));
    });
  }

  /** The vehicle's loans and rentals, newest start first. */
  async bookings(
    actor: AuthenticatedTenantUser,
    id: string,
    filter: { status?: VehicleBookingStatus },
    page: { page: number; pageSize: number },
  ): Promise<{ items: BookingView[]; total: number }> {
    const vehicle = await this.findVisible(actor, id);
    const atHome = await this.worksAtHome(actor, vehicle);
    const { items, total } = await this.availability.history(
      actor.tenantId,
      id,
      filter,
      page,
    );
    const now = this.clock.now();
    return {
      items: items.map((b) => forViewer(bookingView(b, now), atHome)!),
      total,
    };
  }

  async odometerHistory(
    actor: AuthenticatedTenantUser,
    id: string,
    page: { page: number; pageSize: number },
  ): Promise<{ items: OdometerReading[]; total: number }> {
    await this.findVisible(actor, id);
    return this.vehicles.listOdometerReadings(actor.tenantId, id, page);
  }

  /**
   * A new latest reading for a locked vehicle (manual, or a loan/rental
   * handover or return): never below the current km (or `minKm`), never
   * before the latest reading. Updates the current odometer.
   */
  recordReading(
    vehicle: Vehicle,
    reading: Omit<NewOdometerReading, 'tenantId' | 'vehicleId'>,
    minKm?: number | null,
  ): Promise<OdometerReading> {
    return this.odometer.record(vehicle, reading, minKm);
  }

  /** Whether the actor works in the vehicle's home branch (any status). */
  private async worksAtHome(
    actor: AuthenticatedTenantUser,
    vehicle: Vehicle,
  ): Promise<boolean> {
    if (!vehicle.homeBranchId) return false;
    return (
      (await this.branches.findAccessible(
        viewerOf(actor),
        vehicle.homeBranchId,
      )) !== null
    );
  }

  /**
   * Open loans/rentals-in of the vehicle to branches the actor works in
   * (the branch holds the vehicle while the booking is ACTIVE).
   */
  private async borrowerBranches(
    actor: AuthenticatedTenantUser,
    vehicle: Vehicle,
  ): Promise<{ booking: VehicleBooking; branch: Branch }[]> {
    const held = (
      await this.availability.open(actor.tenantId, vehicle.id)
    ).filter((b) => b.kind !== 'RENTAL_OUT' && b.branchId);
    if (held.length === 0) return [];
    const accessible = await this.accessibleBranches(actor);
    return held.flatMap((booking) => {
      const branch = accessible.get(booking.branchId!);
      return branch ? [{ booking, branch }] : [];
    });
  }

  /** Every branch (any status) the actor works in, by id: one query. */
  private async accessibleBranches(
    actor: AuthenticatedTenantUser,
  ): Promise<Map<string, Branch>> {
    const branches = await this.branches.listAccessible(viewerOf(actor), {
      includeClosed: true,
    });
    return new Map(branches.map((b) => [b.id, b]));
  }

  /**
   * ACTIVE branches the actor works in that have an open rental-in of this
   * (EXTERNAL) vehicle: their staff may change it while the rental is open.
   */
  private async rentingBranches(
    actor: AuthenticatedTenantUser,
    vehicle: Vehicle,
  ): Promise<Branch[]> {
    if (vehicle.ownershipType !== VehicleOwnershipType.EXTERNAL) return [];
    return (await this.borrowerBranches(actor, vehicle))
      .filter(
        ({ booking, branch }) =>
          booking.kind === VehicleAccessType.RENTAL_IN &&
          branch.status === BranchStatus.ACTIVE,
      )
      .map(({ branch }) => branch);
  }

  private async canSee(
    actor: AuthenticatedTenantUser,
    vehicle: Vehicle,
  ): Promise<boolean> {
    if (await this.worksAtHome(actor, vehicle)) return true;
    if ((await this.borrowerBranches(actor, vehicle)).length > 0) return true;
    if (vehicle.ownershipType !== VehicleOwnershipType.EXTERNAL) return false;
    // Outside vehicles: staff of any branch that has rented it (handed
    // over at least once), even after the rental ended.
    const rentedBy = await this.availability.rentalInBranchIds(
      actor.tenantId,
      vehicle.id,
    );
    if (rentedBy.length === 0) return false;
    const accessible = await this.accessibleBranches(actor);
    return rentedBy.some((id) => accessible.has(id));
  }

  /** The error for a visible vehicle the actor may not change this way. */
  private async notChangeable(
    actor: AuthenticatedTenantUser,
    vehicle: Vehicle,
    externalError: () => AppError,
  ): Promise<AppError> {
    if (!(await this.canSee(actor, vehicle))) return vehicleNotFound();
    return vehicle.ownershipType === VehicleOwnershipType.EXTERNAL
      ? externalError()
      : homeBranchOnly();
  }

  /**
   * Locks one of the school's own vehicles whose home branch the actor works
   * in (any status, any branch status). Borrowing staff get
   * VEHICLE_HOME_BRANCH_ONLY; outside vehicles VEHICLE_NOT_TENANT_OWNED.
   */
  async lockOwned(
    actor: AuthenticatedTenantUser,
    id: string,
  ): Promise<Vehicle> {
    const vehicle = await this.vehicles.lockById(actor.tenantId, id);
    if (!vehicle) throw vehicleNotFound();
    if (await this.worksAtHome(actor, vehicle)) return vehicle;
    throw await this.notChangeable(actor, vehicle, notTenantOwned);
  }

  /** Locks a vehicle that day-to-day work may change: not retired, home ACTIVE. */
  async lockWorkable(
    actor: AuthenticatedTenantUser,
    id: string,
  ): Promise<Vehicle> {
    const vehicle = await this.lockOwned(actor, id);
    assertWorkable(vehicle);
    return vehicle;
  }

  /**
   * Details, compliance and corrections: home staff (as lockWorkable), or,
   * for an outside vehicle, staff of a branch with an open rental-in of it.
   * Returns the branches whose offered classes bound a reclassification.
   */
  private async lockEditable(
    actor: AuthenticatedTenantUser,
    id: string,
  ): Promise<{ vehicle: Vehicle; classBranchIds: string[] }> {
    const vehicle = await this.vehicles.lockById(actor.tenantId, id);
    if (!vehicle) throw vehicleNotFound();
    if (await this.worksAtHome(actor, vehicle)) {
      assertWorkable(vehicle);
      return { vehicle, classBranchIds: [vehicle.homeBranchId!] };
    }
    const renting = await this.rentingBranches(actor, vehicle);
    if (renting.length > 0) {
      return { vehicle, classBranchIds: renting.map((b) => b.id) };
    }
    throw await this.notChangeable(actor, vehicle, rentalNotOpen);
  }

  /**
   * Status and odometer readings: home staff (as lockWorkable), staff of an
   * ACTIVE branch that has the vehicle on an active loan, or (outside
   * vehicles) on an open rental-in.
   */
  private async lockOperable(
    actor: AuthenticatedTenantUser,
    id: string,
  ): Promise<Vehicle> {
    const vehicle = await this.vehicles.lockById(actor.tenantId, id);
    if (!vehicle) throw vehicleNotFound();
    if (await this.worksAtHome(actor, vehicle)) {
      assertWorkable(vehicle);
      return vehicle;
    }
    if ((await this.rentingBranches(actor, vehicle)).length > 0) return vehicle;
    const holding = (await this.borrowerBranches(actor, vehicle)).find(
      ({ booking, branch }) =>
        booking.kind === VehicleAccessType.INTERNAL_LOAN &&
        booking.status === VehicleBookingStatus.ACTIVE &&
        branch.status === BranchStatus.ACTIVE,
    );
    if (holding) return vehicle;
    throw await this.notChangeable(actor, vehicle, rentalNotOpen);
  }

  private async lockActiveBranch(
    actor: AuthenticatedTenantUser,
    branchId: string,
  ): Promise<Branch> {
    const branch = await this.branches.lockAccessible(
      viewerOf(actor),
      branchId,
    );
    if (!branch) {
      throw new AppError('NOT_FOUND', 'BRANCH_NOT_FOUND', 'Branch not found');
    }
    assertBranchActive(branch);
    return branch;
  }

  private async lockTenant(tenantId: string): Promise<void> {
    if (!(await this.tenants.lockById(tenantId))) {
      throw new AppError(
        'UNAUTHORIZED',
        'SESSION_INVALID',
        'Session is no longer valid',
      );
    }
  }

  /** BRANCH_PROFILE_INCOMPLETE / VEHICLE_CLASS_NOT_OFFERED from the branch gate. */
  private async assertOffered(
    tenantId: string,
    branchId: string,
    vehicleClassId: string,
  ): Promise<void> {
    const vehicleClass = await this.classById(vehicleClassId);
    await this.branchCapability.assertCanServe(
      tenantId,
      branchId,
      vehicleClass.code,
    );
  }

  private async parseDetails(input: VehicleInput): Promise<VehicleDetails> {
    const [vehicleClass] = await this.catalog.resolveCodes([
      input.vehicleClass,
    ]);
    return {
      registrationNumber: parseRegistrationNumber(input.registrationNumber),
      vehicleClassId: vehicleClass!.id,
      make: input.make,
      model: input.model,
      year: input.year ?? null,
      transmission: input.transmission ?? null,
      hasDualControls: input.hasDualControls ?? false,
      revenueLicenceNumber: blankToNull(input.revenueLicenceNumber),
      revenueLicenceExpiresOn: parseDate(
        input.revenueLicenceExpiresOn,
        'revenueLicenceExpiresOn',
      ),
      insuranceProvider: blankToNull(input.insuranceProvider),
      insurancePolicyNumber: blankToNull(input.insurancePolicyNumber),
      insuranceExpiresOn: parseDate(
        input.insuranceExpiresOn,
        'insuranceExpiresOn',
      ),
    };
  }

  private async parseChange(
    input: VehicleChangeInput,
  ): Promise<Partial<VehicleDetails>> {
    const change: Partial<VehicleDetails> = {};
    if (input.registrationNumber != null) {
      change.registrationNumber = parseRegistrationNumber(
        input.registrationNumber,
      );
    }
    if (input.vehicleClass != null) {
      change.vehicleClassId = (
        await this.catalog.resolveCodes([input.vehicleClass])
      )[0]!.id;
    }
    if (input.make != null) change.make = input.make;
    if (input.model != null) change.model = input.model;
    if (input.year !== undefined) change.year = input.year;
    if (input.transmission !== undefined) {
      change.transmission = input.transmission;
    }
    if (input.hasDualControls != null) {
      change.hasDualControls = input.hasDualControls;
    }
    if (input.revenueLicenceNumber !== undefined) {
      change.revenueLicenceNumber = blankToNull(input.revenueLicenceNumber);
    }
    if (input.revenueLicenceExpiresOn !== undefined) {
      change.revenueLicenceExpiresOn = parseDate(
        input.revenueLicenceExpiresOn,
        'revenueLicenceExpiresOn',
      );
    }
    if (input.insuranceProvider !== undefined) {
      change.insuranceProvider = blankToNull(input.insuranceProvider);
    }
    if (input.insurancePolicyNumber !== undefined) {
      change.insurancePolicyNumber = blankToNull(input.insurancePolicyNumber);
    }
    if (input.insuranceExpiresOn !== undefined) {
      change.insuranceExpiresOn = parseDate(
        input.insuranceExpiresOn,
        'insuranceExpiresOn',
      );
    }
    return change;
  }

  private async classById(id: string): Promise<VehicleClass> {
    const found = (await this.catalog.list()).find((c) => c.id === id);
    if (!found) throw new Error(`vehicle class ${id} is not in the catalog`);
    return found;
  }

  private async reload(vehicle: Vehicle): Promise<Vehicle> {
    return (await this.vehicles.findById(vehicle.tenantId, vehicle.id))!;
  }

  /**
   * Read-only twin of lockWorkable (no row lock): a school vehicle whose
   * home branch the actor works in, not retired, home ACTIVE.
   */
  async findWorkable(
    actor: AuthenticatedTenantUser,
    id: string,
  ): Promise<Vehicle> {
    const vehicle = await this.vehicles.findById(actor.tenantId, id);
    if (!vehicle) throw vehicleNotFound();
    if (!(await this.worksAtHome(actor, vehicle))) {
      throw await this.notChangeable(actor, vehicle, notTenantOwned);
    }
    assertWorkable(vehicle);
    return vehicle;
  }

  /** A vehicle the actor can see, or VEHICLE_NOT_FOUND. */
  async findVisible(
    actor: AuthenticatedTenantUser,
    id: string,
  ): Promise<Vehicle> {
    const vehicle = await this.vehicles.findById(actor.tenantId, id);
    if (!vehicle || !(await this.canSee(actor, vehicle))) {
      throw vehicleNotFound();
    }
    return vehicle;
  }

  /**
   * The vehicle as the actor sees it (readiness, service, usage, flags).
   * Readiness is judged for the branch holding the vehicle, or for
   * `perspectiveBranchId` (a branch's list) when given.
   */
  async view(
    actor: AuthenticatedTenantUser,
    vehicle: Vehicle,
  ): Promise<VehicleView> {
    return (await this.views(actor, [vehicle]))[0]!;
  }

  private async views(
    actor: AuthenticatedTenantUser,
    vehicles: Vehicle[],
    perspectiveBranchId?: string,
    now: Date = this.clock.now(),
  ): Promise<VehicleView[]> {
    if (vehicles.length === 0) return [];
    const [open, accessible] = await Promise.all([
      this.availability.openByVehicle(
        actor.tenantId,
        vehicles.map((v) => v.id),
      ),
      this.branches.listAccessible(viewerOf(actor), { includeClosed: true }),
    ]);
    const accessibleById = new Map(accessible.map((b) => [b.id, b]));
    const holders = new Map(
      vehicles.map((v) => [v.id, currentHolder(open.get(v.id) ?? [])]),
    );
    const branchIds = [
      ...new Set(
        vehicles.flatMap((v) => {
          const holder = holdingBranchId(v.homeBranchId, holders.get(v.id)!);
          return [v.homeBranchId, holder].filter((id): id is string => !!id);
        }),
      ),
    ];
    const today = businessToday(now);
    const [classes, states, plans, certificateFacts] = await Promise.all([
      this.catalog.list(),
      this.branchProfiles.states(actor.tenantId, branchIds),
      this.maintenance.servicePlans(
        actor.tenantId,
        vehicles.map((v) => v.id),
      ),
      this.certificates.statusFacts(
        actor.tenantId,
        vehicles
          .filter((v) => v.ownershipType === VehicleOwnershipType.TENANT_OWNED)
          .map((v) => v.id),
        today,
      ),
    ]);
    const canOperate = tenantRoleHasPermissions(actor.role, [
      TenantPermission.VEHICLES_OPERATE,
    ]);
    const canManage = tenantRoleHasPermissions(actor.role, [
      TenantPermission.VEHICLES_MANAGE,
    ]);
    return vehicles.map((vehicle) => {
      const bookings = open.get(vehicle.id) ?? [];
      const holder = holders.get(vehicle.id)!;
      const holding = holdingBranchId(vehicle.homeBranchId, holder);
      const external = vehicle.ownershipType === VehicleOwnershipType.EXTERNAL;
      // An outside vehicle is with nobody between rentals.
      const idle = external && holder.kind !== 'BRANCH';
      const judgedAt = perspectiveBranchId ?? holding ?? vehicle.homeBranchId;
      const elsewhere = idle
        ? 'NOT_ON_RENTAL'
        : holder.kind === 'RENTED_OUT'
          ? 'RENTED_OUT'
          : judgedAt !== holding
            ? 'ON_LOAN'
            : null;
      const classBranch = holding ?? vehicle.homeBranchId;
      const offered = classBranch
        ? (states.get(classBranch)?.offeredVehicleClassIds ?? [])
        : [];
      const renter =
        external &&
        bookings.some(
          (b) =>
            b.kind === VehicleAccessType.RENTAL_IN &&
            accessibleById.get(b.branchId!)?.status === BranchStatus.ACTIVE,
        );
      const homeActive = vehicle.homeBranch?.status === BranchStatus.ACTIVE;
      const retired = vehicle.status === VehicleStatus.RETIRED;
      const atHome =
        !!vehicle.homeBranchId && accessibleById.has(vehicle.homeBranchId);
      const holdsOnLoan =
        holder.kind === 'BRANCH' &&
        holder.booking.kind === VehicleAccessType.INTERNAL_LOAN &&
        accessibleById.get(holder.branchId)?.status === BranchStatus.ACTIVE;
      const service = serviceStatus(
        plans.get(vehicle.id) ?? null,
        vehicle.currentOdometerKm,
        today,
      );
      return {
        vehicle,
        vehicleClass: classes.find((c) => c.id === vehicle.vehicleClassId)!,
        readiness: evaluateVehicleReadiness(
          {
            status: vehicle.status,
            classOffered: idle || offered.includes(vehicle.vehicleClassId),
            elsewhere,
            external,
            revenueLicenceExpiresOn: vehicle.revenueLicenceExpiresOn,
            insuranceExpiresOn: vehicle.insuranceExpiresOn,
            service,
          },
          today,
        ),
        service,
        trainingCertificate: external
          ? null
          : certificateSummary(
              certificateFacts.get(vehicle.id)?.covering ?? [],
              certificateFacts.get(vehicle.id)?.lastExpiry ?? null,
              today,
            ),
        usage:
          holder.kind === 'HOME'
            ? null
            : forViewer(bookingView(holder.booking, now), atHome),
        nextBooking: forViewer(nextOf(bookings, now), atHome),
        viewerAccess: atHome ? 'HOME' : external ? 'RENTER' : 'BORROWER',
        canOperate: atHome
          ? canOperate && homeActive && !retired
          : external
            ? canOperate && renter
            : canOperate && holdsOnLoan,
        canManage: atHome && canManage && homeActive,
        canRecordTrainingCertificate:
          atHome && !external && canOperate && homeActive && !retired,
        canVoidTrainingCertificate:
          atHome && !external && canManage && homeActive && !retired,
      };
    });
  }

  /**
   * The list's training-certificate filter as vehicle filters, evaluated on
   * today's business date (no stored status).
   */
  private async certificateFilter(
    tenantId: string,
    today: Date,
    status: TrainingCertificateStatus | undefined,
    expiresBy: string | undefined,
  ): Promise<Pick<VehicleListFilter, 'ids' | 'withoutTrainingCertificate'>> {
    if (!status && !expiresBy) return {};
    if (expiresBy && (status === 'NOT_RECORDED' || status === 'EXPIRED')) {
      // certificateExpiresBy compares the current certificate's expiry.
      throw new AppError(
        'BAD_REQUEST',
        'CERTIFICATE_FILTER_CONFLICT',
        'certificateExpiresBy applies to vehicles with a current certificate (VALID or EXPIRING_SOON)',
      );
    }
    if (status === 'NOT_RECORDED') return { withoutTrainingCertificate: true };
    const ids = await this.certificates.vehicleIdsMatching(tenantId, today, {
      status,
      expiresBy: parseDate(expiresBy, 'certificateExpiresBy') ?? undefined,
    });
    return { ids };
  }

  private audited(
    actor: AuthenticatedTenantUser,
    vehicle: Vehicle,
    action: TenantAuditAction,
    meta: RequestMeta,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    return this.audit.record({
      tenantId: actor.tenantId,
      actorTenantUserId: actor.id,
      action,
      target: { type: TenantAuditTarget.VEHICLE, id: vehicle.id },
      branchId: vehicle.homeBranchId ?? undefined,
      metadata: {
        registrationNumber: vehicle.registrationNumber,
        ...metadata,
      },
      meta,
    });
  }
}

function assertWorkable(vehicle: Vehicle): void {
  if (vehicle.status === VehicleStatus.RETIRED) {
    throw new AppError(
      'CONFLICT',
      'VEHICLE_RETIRED',
      'Reactivate this vehicle before changing it',
    );
  }
  assertBranchActive(vehicle.homeBranch);
}

function assertOdometerNotInFuture(at: Date, now: Date): void {
  assertNotInFuture(
    at,
    now,
    'ODOMETER_IN_FUTURE',
    'An odometer reading cannot be dated in the future',
  );
}

export function bookingView(booking: VehicleBooking, now: Date): BookingView {
  return { ...booking, ...bookingFlags(booking, now) };
}

/**
 * Rental-out renters are the home branch's business: other viewers
 * (borrowing or renting staff) see that the vehicle is rented out, not to
 * whom.
 */
function forViewer(
  booking: BookingView | null,
  atHome: boolean,
): BookingView | null {
  if (!booking || atHome || booking.renterName === null) return booking;
  return { ...booking, renterName: null };
}

function nextOf(bookings: VehicleBooking[], now: Date): BookingView | null {
  const next = nextScheduled(bookings);
  return next ? bookingView(next, now) : null;
}

function notTenantOwned(): AppError {
  return new AppError(
    'CONFLICT',
    'VEHICLE_NOT_TENANT_OWNED',
    "This is a rented-in vehicle; only the school's own vehicles allow this",
  );
}

function rentalNotOpen(): AppError {
  return new AppError(
    'FORBIDDEN',
    'RENTAL_IN_NOT_OPEN',
    'A rented-in vehicle can only be changed during an open rental by the renting branch',
  );
}

function homeBranchOnly(): AppError {
  return new AppError(
    'FORBIDDEN',
    'VEHICLE_HOME_BRANCH_ONLY',
    "Only staff of the vehicle's home branch can do this",
  );
}

function assertBranchActive(branch: { status: BranchStatus } | null): void {
  if (branch?.status !== BranchStatus.ACTIVE) {
    throw new AppError(
      'CONFLICT',
      'BRANCH_CLOSED',
      'The branch is closed; reopen it before changing its vehicles',
    );
  }
}

function blankToNull(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

function parseDate(
  value: string | null | undefined,
  field: string,
): Date | null {
  if (value === null || value === undefined) return null;
  try {
    return parseIsoDate(value);
  } catch {
    throw new AppError(
      'BAD_REQUEST',
      'INVALID_DATE',
      `${field} must be a valid YYYY-MM-DD date`,
    );
  }
}

/** Detail fields as audit metadata (dates as YYYY-MM-DD). */
function detailMetadata(details: VehicleDetails) {
  const date = (d: Date | null) => (d ? toIsoDate(d) : null);
  return {
    registrationNumber: details.registrationNumber,
    vehicleClassId: details.vehicleClassId,
    make: details.make,
    model: details.model,
    year: details.year,
    transmission: details.transmission,
    hasDualControls: details.hasDualControls,
    revenueLicenceNumber: details.revenueLicenceNumber,
    revenueLicenceExpiresOn: date(details.revenueLicenceExpiresOn),
    insuranceProvider: details.insuranceProvider,
    insurancePolicyNumber: details.insurancePolicyNumber,
    insuranceExpiresOn: date(details.insuranceExpiresOn),
  };
}

type Scalar = string | number | boolean | null;

function diff(
  before: Record<string, Scalar>,
  after: Record<string, Scalar>,
): Record<string, { from: Scalar; to: Scalar }> {
  const changes: Record<string, { from: Scalar; to: Scalar }> = {};
  for (const key of Object.keys(before)) {
    if (before[key] !== after[key]) {
      changes[key] = { from: before[key]!, to: after[key]! };
    }
  }
  return changes;
}

function vehicleNotFound(): AppError {
  return new AppError('NOT_FOUND', 'VEHICLE_NOT_FOUND', 'Vehicle not found');
}
