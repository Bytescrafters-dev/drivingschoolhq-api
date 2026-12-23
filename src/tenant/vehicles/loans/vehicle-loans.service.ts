import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../../common/clock/clock.js';
import { AppError } from '../../../common/errors/app-error.js';
import type { RequestMeta } from '../../../common/http/request-meta.js';
import {
  BranchStatus,
  OdometerSource,
  VehicleOwnershipType,
  VehicleStatus,
} from '../../../generated/prisma/enums.js';
import { TransactionManager } from '../../../prisma/transaction-manager.js';
import { VehicleClassCatalogService } from '../../../reference-data/vehicle-classes/vehicle-class-catalog.service.js';
import {
  TenantAuditAction,
  TenantAuditTarget,
} from '../../audit/common/tenant-audit-action.js';
import { TenantAuditService } from '../../audit/tenant-audit.service.js';
import type { AuthenticatedTenantUser } from '../../auth/interfaces/authenticated-tenant-user.js';
import { viewerOf } from '../../branches/branch-access.service.js';
import {
  BRANCH_REPOSITORY,
  type Branch,
  type BranchRepository,
} from '../../branches/interfaces/branch.repository.js';
import type { WorkingBranch } from '../../branches/interfaces/working-branch.js';
import {
  BranchCapabilityService,
  type ServingBlocker,
} from '../../branches/profile/branch-capability.service.js';
import { TenantPermission } from '../../permissions/tenant-permission.js';
import { tenantRoleHasPermissions } from '../../permissions/tenant-role-permissions.js';
import {
  assertCanHandOver,
  assertCanReturn,
  assertCancellable,
  assertEditable,
  assertPlannedPeriod,
  blankToNull,
  eventTime,
} from '../availability/booking-lifecycle.js';
import {
  bookingFlags,
  type BookingFlags,
  isOpen,
  occupiedPeriod,
} from '../availability/booking-period.js';
import { distanceOf } from '../availability/interfaces/booking-record.response.js';
import { VehicleAvailabilityService } from '../availability/vehicle-availability.service.js';
import {
  VEHICLE_REPOSITORY,
  type Vehicle,
  type VehicleRepository,
} from '../interfaces/vehicle.repository.js';
import { VehiclesService } from '../vehicles.service.js';
import {
  type LoanChange,
  type LoanListFilter,
  VEHICLE_LOAN_REPOSITORY,
  type VehicleLoan,
  type VehicleLoanRepository,
} from './interfaces/vehicle-loan.repository.js';

export interface BookLoanInput {
  branchId: string;
  /** ISO date-times. */
  startsAt: string;
  endsAt: string;
  notes?: string | null;
}

export type LoanChangeInput = Partial<Omit<BookLoanInput, 'branchId'>>;

/** A branch the vehicle could be lent to, or why not. */
export interface LoanTarget {
  id: string;
  name: string;
  canBorrow: boolean;
  blocker: ServingBlocker | null;
}

export interface HandoverInput {
  odometerKm: number;
  /** ISO date-time; defaults to now. */
  at?: string;
  notes?: string | null;
}

/** A loan as seen by a particular actor. */
export interface LoanView extends BookingFlags {
  loan: VehicleLoan;
  /** Distance driven on the loan (once returned). */
  distanceKm: number | null;
  /** May edit or cancel it (lending side, VEHICLES_MANAGE, while open). */
  canManage: boolean;
  /** May record the handover/return (either side, VEHICLES_OPERATE, while open). */
  canOperate: boolean;
}

/**
 * Internal loans: a school vehicle temporarily used by another branch of the
 * same school. The vehicle stays one record and keeps its home branch; while
 * the loan is ACTIVE the borrowing branch holds it and the home branch
 * cannot use it.
 * - booked, edited and cancelled by the lending side (staff of the home
 *   branch with VEHICLES_MANAGE); the borrower is any ACTIVE branch of the
 *   school that offers the vehicle's class; no approval step;
 * - handed over and returned by staff of either branch (VEHICLES_OPERATE),
 *   with an odometer reading each time (INTERNAL_LOAN_HANDOVER/RETURN);
 * - open loans never overlap another loan or rental of the vehicle.
 * Lock order: vehicle → lender and borrower branches in id order (no tenant
 * lock: loans don't touch plan limits). Every change is audited in the same
 * transaction.
 */
@Injectable()
export class VehicleLoansService {
  constructor(
    @Inject(VEHICLE_LOAN_REPOSITORY)
    private readonly loans: VehicleLoanRepository,
    @Inject(BRANCH_REPOSITORY) private readonly branches: BranchRepository,
    @Inject(VEHICLE_REPOSITORY) private readonly vehicleRepo: VehicleRepository,
    private readonly vehicles: VehiclesService,
    private readonly availability: VehicleAvailabilityService,
    private readonly branchCapability: BranchCapabilityService,
    private readonly catalog: VehicleClassCatalogService,
    private readonly audit: TenantAuditService,
    private readonly tx: TransactionManager,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** Loans the working branch lends (OUT) and/or borrows (IN). */
  async list(
    actor: AuthenticatedTenantUser,
    branch: WorkingBranch,
    filter: LoanListFilter,
    page: { page: number; pageSize: number },
  ): Promise<{ items: LoanView[]; total: number }> {
    const { items, total } = await this.loans.listForBranch(
      actor.tenantId,
      branch.id,
      filter,
      page,
    );
    const sides = await this.sidesOf(actor);
    return { items: items.map((loan) => this.view(actor, loan, sides)), total };
  }

  /**
   * Every other ACTIVE branch of the school, for the borrower picker: those
   * that can take the vehicle's class first, then the rest with the reason.
   * Same access as booking (lending side). Period clashes are checked when
   * booking.
   */
  async loanTargets(
    actor: AuthenticatedTenantUser,
    vehicleId: string,
  ): Promise<LoanTarget[]> {
    const vehicle = await this.vehicles.findWorkable(actor, vehicleId);
    if (vehicle.ownershipType !== VehicleOwnershipType.TENANT_OWNED) {
      throw new AppError(
        'CONFLICT',
        'VEHICLE_NOT_TENANT_OWNED',
        "Only the school's own vehicles can be lent to a branch",
      );
    }
    // School-wide on purpose: lenders may lend to branches they don't work in.
    const others = (
      await this.branches.listForTenant(actor.tenantId, {
        includeClosed: false,
      })
    ).filter((b) => b.id !== vehicle.homeBranchId);
    const blockers = await this.branchCapability.blockersFor(
      actor.tenantId,
      others.map((b) => b.id),
      vehicle.vehicleClassId,
    );
    const targets = others.map((b) => {
      const blocker = blockers.get(b.id) ?? null;
      return { id: b.id, name: b.name, canBorrow: blocker === null, blocker };
    });
    // Stable: eligible first, each group in branch-list order.
    return [
      ...targets.filter((t) => t.canBorrow),
      ...targets.filter((t) => !t.canBorrow),
    ];
  }

  async get(actor: AuthenticatedTenantUser, id: string): Promise<LoanView> {
    const loan = await this.loans.findById(actor.tenantId, id);
    const sides = await this.sidesOf(actor);
    if (!loan || !visible(loan, sides)) throw loanNotFound();
    return this.view(actor, loan, sides);
  }

  async book(
    actor: AuthenticatedTenantUser,
    vehicleId: string,
    input: BookLoanInput,
    meta: RequestMeta,
  ): Promise<LoanView> {
    const period = {
      startsAt: new Date(input.startsAt),
      endsAt: new Date(input.endsAt),
    };
    assertPlannedPeriod(period, this.clock.now());
    return this.tx.run(async () => {
      const vehicle = await this.vehicles.lockWorkable(actor, vehicleId);
      if (vehicle.ownershipType !== VehicleOwnershipType.TENANT_OWNED) {
        throw new AppError(
          'CONFLICT',
          'VEHICLE_NOT_TENANT_OWNED',
          "Only the school's own vehicles can be lent to a branch",
        );
      }
      if (input.branchId === vehicle.homeBranchId) {
        throw new AppError(
          'BAD_REQUEST',
          'LOAN_TO_HOME_BRANCH',
          'A vehicle cannot be lent to its own home branch',
        );
      }
      const borrower = await this.lockLoanBranches(
        actor,
        vehicle.homeBranchId!,
        input.branchId,
      );
      await this.assertBorrowerServes(actor, borrower, vehicle);
      await this.availability.assertFree(actor.tenantId, vehicleId, period);
      const loan = await this.availability.keepingTraining(vehicle, () =>
        this.loans.create({
          tenantId: actor.tenantId,
          vehicleId,
          lenderBranchId: vehicle.homeBranchId!,
          branchId: borrower.id,
          startsAt: period.startsAt,
          endsAt: period.endsAt,
          notes: blankToNull(input.notes),
          createdByTenantUserId: actor.id,
        }),
      );
      await this.audited(
        actor,
        loan,
        TenantAuditAction.VEHICLE_LOAN_BOOKED,
        meta,
        {
          startsAt: loan.startsAt.toISOString(),
          endsAt: loan.endsAt.toISOString(),
        },
      );
      return this.view(actor, loan, await this.sidesOf(actor));
    });
  }

  /** Period and notes; once handed over only the end and notes change. */
  async update(
    actor: AuthenticatedTenantUser,
    id: string,
    input: LoanChangeInput,
    meta: RequestMeta,
  ): Promise<LoanView> {
    const change: LoanChange = {};
    if (input.startsAt != null) change.startsAt = new Date(input.startsAt);
    if (input.endsAt != null) change.endsAt = new Date(input.endsAt);
    if (input.notes !== undefined) change.notes = blankToNull(input.notes);
    return this.tx.run(async () => {
      const { loan, vehicle } = await this.lockLoan(actor, id, 'MANAGE');
      assertEditable(loan, change);
      const next = { ...loan, ...change };
      const periodChanged =
        next.startsAt.getTime() !== loan.startsAt.getTime() ||
        next.endsAt.getTime() !== loan.endsAt.getTime();
      if (periodChanged) {
        const now = this.clock.now();
        assertPlannedPeriod(next, now);
        await this.availability.assertFree(
          actor.tenantId,
          loan.vehicleId,
          occupiedPeriod(next, now),
          loan.id,
        );
      }
      const changes = diff(loanMetadata(loan), loanMetadata(next));
      if (Object.keys(changes).length === 0) {
        return this.view(actor, loan, await this.sidesOf(actor));
      }
      const updated = await this.availability.keepingTraining(vehicle, () =>
        this.loans.update(actor.tenantId, id, change),
      );
      await this.audited(
        actor,
        updated,
        TenantAuditAction.VEHICLE_LOAN_UPDATED,
        meta,
        { changes },
      );
      return this.view(actor, updated, await this.sidesOf(actor));
    });
  }

  /** The borrower takes the vehicle: ACTIVE from now on. */
  async handOver(
    actor: AuthenticatedTenantUser,
    id: string,
    input: HandoverInput,
    meta: RequestMeta,
  ): Promise<LoanView> {
    const now = this.clock.now();
    const at = eventTime(input.at, now);
    return this.tx.run(async () => {
      const { loan, vehicle } = await this.lockLoan(actor, id, 'OPERATE');
      assertCanHandOver(loan, at);
      await this.availability.assertNotInTraining(actor.tenantId, vehicle.id);
      if (vehicle.status !== VehicleStatus.ACTIVE) {
        throw new AppError(
          'CONFLICT',
          'VEHICLE_NOT_USABLE',
          'Set the vehicle back to Active before handing it over',
        );
      }
      const borrower = await this.lockLoanBranches(
        actor,
        loan.lenderBranch.id,
        loan.borrowerBranch.id,
      );
      // The borrower must still offer the class at the moment of use.
      await this.assertBorrowerServes(actor, borrower, vehicle);
      await this.availability.assertNotHandedOver(
        actor.tenantId,
        vehicle.id,
        loan.id,
      );
      await this.availability.assertFree(
        actor.tenantId,
        vehicle.id,
        occupiedPeriod({ ...loan, status: 'ACTIVE', handedOverAt: at }, now),
        loan.id,
      );
      await this.vehicles.recordReading(vehicle, {
        readingKm: input.odometerKm,
        recordedAt: at,
        sourceType: OdometerSource.INTERNAL_LOAN_HANDOVER,
        sourceId: loan.id,
        recordedByTenantUserId: actor.id,
        notes: null,
      });
      const updated = await this.availability.keepingTraining(vehicle, () =>
        this.loans.handOver(actor.tenantId, id, {
          handedOverAt: at,
          handoverOdometerKm: input.odometerKm,
          handedOverByTenantUserId: actor.id,
          ...(input.notes !== undefined
            ? { notes: blankToNull(input.notes) }
            : {}),
        }),
      );
      await this.audited(
        actor,
        updated,
        TenantAuditAction.VEHICLE_LOAN_HANDED_OVER,
        meta,
        { handedOverAt: at.toISOString(), odometerKm: input.odometerKm },
      );
      return this.view(actor, updated, await this.sidesOf(actor));
    });
  }

  /** The vehicle is back home: the loan is COMPLETED. */
  async return(
    actor: AuthenticatedTenantUser,
    id: string,
    input: HandoverInput,
    meta: RequestMeta,
  ): Promise<LoanView> {
    const at = eventTime(input.at, this.clock.now());
    return this.tx.run(async () => {
      const { loan, vehicle } = await this.lockLoan(actor, id, 'OPERATE');
      assertCanReturn(loan, at);
      await this.availability.assertNotInTraining(actor.tenantId, vehicle.id);
      await this.vehicles.recordReading(
        vehicle,
        {
          readingKm: input.odometerKm,
          recordedAt: at,
          sourceType: OdometerSource.INTERNAL_LOAN_RETURN,
          sourceId: loan.id,
          recordedByTenantUserId: actor.id,
          notes: null,
        },
        loan.handoverOdometerKm,
      );
      const updated = await this.loans.markReturned(actor.tenantId, id, {
        returnedAt: at,
        returnOdometerKm: input.odometerKm,
        returnedByTenantUserId: actor.id,
        ...(input.notes !== undefined
          ? { notes: blankToNull(input.notes) }
          : {}),
      });
      await this.audited(
        actor,
        updated,
        TenantAuditAction.VEHICLE_LOAN_RETURNED,
        meta,
        {
          returnedAt: at.toISOString(),
          odometerKm: input.odometerKm,
          distanceKm: input.odometerKm - loan.handoverOdometerKm!,
        },
      );
      return this.view(actor, updated, await this.sidesOf(actor));
    });
  }

  async cancel(
    actor: AuthenticatedTenantUser,
    id: string,
    reason: string | null | undefined,
    meta: RequestMeta,
  ): Promise<LoanView> {
    return this.tx.run(async () => {
      const { loan, vehicle } = await this.lockLoan(actor, id, 'MANAGE');
      assertCancellable(loan);
      const updated = await this.availability.keepingTraining(vehicle, () =>
        this.loans.cancel(actor.tenantId, id, {
          cancelledAt: this.clock.now(),
          cancelReason: blankToNull(reason),
          cancelledByTenantUserId: actor.id,
        }),
      );
      await this.audited(
        actor,
        updated,
        TenantAuditAction.VEHICLE_LOAN_CANCELLED,
        meta,
        { reason: updated.cancelReason },
      );
      return this.view(actor, updated, await this.sidesOf(actor));
    });
  }

  /**
   * Locks the loan's vehicle, then reads the loan. VIEW/OPERATE: staff of
   * either branch; MANAGE: the lending side (borrowers get
   * VEHICLE_HOME_BRANCH_ONLY).
   */
  private async lockLoan(
    actor: AuthenticatedTenantUser,
    id: string,
    need: 'OPERATE' | 'MANAGE',
  ): Promise<{ loan: VehicleLoan; vehicle: Vehicle }> {
    const found = await this.loans.findById(actor.tenantId, id);
    const sides = await this.sidesOf(actor);
    if (!found || !visible(found, sides)) throw loanNotFound();
    if (need === 'MANAGE' && !sides.has(found.lenderBranch.id)) {
      throw new AppError(
        'FORBIDDEN',
        'VEHICLE_HOME_BRANCH_ONLY',
        'Only staff of the lending branch can change this loan',
      );
    }
    // Access was established through the loan's branches.
    const vehicle = (await this.vehicleRepo.lockById(
      actor.tenantId,
      found.vehicleId,
    ))!;
    // Re-read under the vehicle lock: the loan may have moved on meanwhile.
    const loan = (await this.loans.findById(actor.tenantId, id))!;
    return { loan, vehicle };
  }

  /** The borrowing branch, locked: any ACTIVE branch of the school. */
  /**
   * Locks the lending and borrowing branches together, in id order, and
   * returns the borrower (any ACTIVE branch of the school). Writing a loan
   * (its row and audit) also takes a key-share lock on the lender branch, so
   * locking only the borrower would let two opposite loans (A→B and B→A)
   * deadlock.
   */
  private async lockLoanBranches(
    actor: AuthenticatedTenantUser,
    lenderBranchId: string,
    borrowerBranchId: string,
  ): Promise<Branch> {
    let branch: Branch | null = null;
    for (const id of [lenderBranchId, borrowerBranchId].sort()) {
      const locked = await this.branches.lockById(actor.tenantId, id);
      if (id === borrowerBranchId) branch = locked;
    }
    if (!branch) {
      throw new AppError('NOT_FOUND', 'BRANCH_NOT_FOUND', 'Branch not found');
    }
    if (branch.status !== BranchStatus.ACTIVE) {
      throw new AppError(
        'CONFLICT',
        'BRANCH_CLOSED',
        'The borrowing branch is closed',
      );
    }
    return branch;
  }

  /** BRANCH_PROFILE_INCOMPLETE / VEHICLE_CLASS_NOT_OFFERED from the branch gate. */
  private async assertBorrowerServes(
    actor: AuthenticatedTenantUser,
    borrower: Branch,
    vehicle: Vehicle,
  ): Promise<void> {
    const vehicleClass = (await this.catalog.list()).find(
      (c) => c.id === vehicle.vehicleClassId,
    )!;
    await this.branchCapability.assertCanServe(
      actor.tenantId,
      borrower.id,
      vehicleClass.code,
    );
  }

  /** Ids of every branch (any status) the actor works in. */
  private async sidesOf(actor: AuthenticatedTenantUser): Promise<Set<string>> {
    const branches = await this.branches.listAccessible(viewerOf(actor), {
      includeClosed: true,
    });
    return new Set(branches.map((b) => b.id));
  }

  private view(
    actor: AuthenticatedTenantUser,
    loan: VehicleLoan,
    sides: Set<string>,
  ): LoanView {
    const open = isOpen(loan);
    return {
      loan,
      ...bookingFlags(loan, this.clock.now()),
      distanceKm: distanceOf(loan),
      canManage:
        open &&
        sides.has(loan.lenderBranch.id) &&
        tenantRoleHasPermissions(actor.role, [
          TenantPermission.VEHICLES_MANAGE,
        ]),
      canOperate:
        open &&
        visible(loan, sides) &&
        tenantRoleHasPermissions(actor.role, [
          TenantPermission.VEHICLES_OPERATE,
        ]),
    };
  }

  private audited(
    actor: AuthenticatedTenantUser,
    loan: VehicleLoan,
    action: TenantAuditAction,
    meta: RequestMeta,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    return this.audit.record({
      tenantId: actor.tenantId,
      actorTenantUserId: actor.id,
      action,
      target: { type: TenantAuditTarget.VEHICLE, id: loan.vehicleId },
      branchId: loan.lenderBranch.id,
      metadata: {
        registrationNumber: loan.vehicle.registrationNumber,
        loanId: loan.id,
        lenderBranchId: loan.lenderBranch.id,
        borrowerBranchId: loan.borrowerBranch.id,
        borrowerBranchName: loan.borrowerBranch.name,
        ...metadata,
      },
      meta,
    });
  }
}

/** Staff of either branch see the loan. */
function visible(loan: VehicleLoan, sides: Set<string>): boolean {
  return sides.has(loan.lenderBranch.id) || sides.has(loan.borrowerBranch.id);
}

function loanNotFound(): AppError {
  return new AppError('NOT_FOUND', 'LOAN_NOT_FOUND', 'Loan not found');
}

type Scalar = string | null;

function loanMetadata(loan: {
  startsAt: Date;
  endsAt: Date;
  notes: string | null;
}): Record<string, Scalar> {
  return {
    startsAt: loan.startsAt.toISOString(),
    endsAt: loan.endsAt.toISOString(),
    notes: loan.notes,
  };
}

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
