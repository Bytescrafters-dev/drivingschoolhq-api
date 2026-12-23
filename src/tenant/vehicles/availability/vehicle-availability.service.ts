import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../../common/clock/clock.js';
import { AppError } from '../../../common/errors/app-error.js';
import {
  VehicleBookingStatus,
  type VehicleBookingStatus as BookingStatus,
} from '../../../generated/prisma/enums.js';
import {
  type BookingKind,
  findConflict,
  heldThroughout,
  occupiedPeriod,
  overlaps,
  type Period,
  trainingPeriod,
  type TrainingUse,
} from './booking-period.js';
import {
  VEHICLE_BOOKING_REPOSITORY,
  type VehicleBooking,
  type VehicleBookingRepository,
} from './interfaces/vehicle-booking.repository.js';
import {
  VEHICLE_TRAINING_USE_REPOSITORY,
  type VehicleTrainingUseRepository,
} from './interfaces/vehicle-training-use.repository.js';

const KIND_LABEL: Record<BookingKind, string> = {
  INTERNAL_LOAN: 'loan',
  RENTAL_IN: 'rental',
  RENTAL_OUT: 'rental-out',
};

/**
 * The single place that decides whether a vehicle is free: loans, rentals
 * in and rentals out share one timeline per vehicle, and open bookings
 * (SCHEDULED/ACTIVE) never overlap. Write checks must run after the caller
 * has locked the vehicle row, so concurrent bookings serialise on it.
 * Practical training sessions reserve a vehicle too: they never overlap each
 * other, and a loan or rental change can't take the vehicle away from one.
 */
@Injectable()
export class VehicleAvailabilityService {
  constructor(
    @Inject(VEHICLE_BOOKING_REPOSITORY)
    private readonly bookings: VehicleBookingRepository,
    @Inject(VEHICLE_TRAINING_USE_REPOSITORY)
    private readonly training: VehicleTrainingUseRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** Open bookings per vehicle (by start). */
  async openByVehicle(
    tenantId: string,
    vehicleIds: string[],
  ): Promise<Map<string, VehicleBooking[]>> {
    const open = await this.bookings.openForVehicles(tenantId, vehicleIds);
    const byVehicle = new Map<string, VehicleBooking[]>();
    for (const booking of open) {
      const list = byVehicle.get(booking.vehicleId) ?? [];
      list.push(booking);
      byVehicle.set(booking.vehicleId, list);
    }
    return byVehicle;
  }

  async open(tenantId: string, vehicleId: string): Promise<VehicleBooking[]> {
    return (
      (await this.openByVehicle(tenantId, [vehicleId])).get(vehicleId) ?? []
    );
  }

  /** VEHICLE_BOOKING_CONFLICT when `period` overlaps another open booking. */
  async assertFree(
    tenantId: string,
    vehicleId: string,
    period: Period,
    excludeId?: string,
  ): Promise<void> {
    const conflict = findConflict(
      period,
      await this.open(tenantId, vehicleId),
      this.clock.now(),
      excludeId,
    );
    if (conflict) {
      const occupied = occupiedPeriod(conflict, this.clock.now());
      throw new AppError(
        'CONFLICT',
        'VEHICLE_BOOKING_CONFLICT',
        `The vehicle is already booked (${KIND_LABEL[conflict.kind]}) from ` +
          `${occupied.startsAt.toISOString()} to ${occupied.endsAt.toISOString()}`,
      );
    }
  }

  /** VEHICLE_IN_USE when another booking currently has the vehicle. */
  async assertNotHandedOver(
    tenantId: string,
    vehicleId: string,
    excludeId: string,
  ): Promise<void> {
    const active = (await this.open(tenantId, vehicleId)).find(
      (b) => b.id !== excludeId && b.status === VehicleBookingStatus.ACTIVE,
    );
    if (active) {
      throw new AppError(
        'CONFLICT',
        'VEHICLE_IN_USE',
        `The vehicle is still out on a ${KIND_LABEL[active.kind]}; return it first`,
      );
    }
  }

  /** Retire/transfer: VEHICLE_HAS_OPEN_BOOKINGS while anything is open. */
  async assertNoOpenBookings(
    tenantId: string,
    vehicleId: string,
  ): Promise<void> {
    if ((await this.open(tenantId, vehicleId)).length > 0) {
      throw new AppError(
        'CONFLICT',
        'VEHICLE_HAS_OPEN_BOOKINGS',
        'Complete or cancel the open loans and rentals of this vehicle first',
      );
    }
  }

  // -- practical training ----------------------------------------------------

  /** Training sessions that reserve or use the vehicles (tenant-wide). */
  trainingUses(tenantId: string, vehicleIds: string[]): Promise<TrainingUse[]> {
    return this.training.openForVehicles(tenantId, vehicleIds);
  }

  /** VEHICLE_RESERVED_FOR_TRAINING when another session needs it then. */
  async assertFreeForTraining(
    tenantId: string,
    vehicleId: string,
    period: Period,
    excludeSessionId?: string,
  ): Promise<void> {
    const now = this.clock.now();
    const clash = (await this.trainingUses(tenantId, [vehicleId])).find(
      (use) =>
        use.sessionId !== excludeSessionId &&
        overlaps(period, trainingPeriod(use, now)),
    );
    if (clash) throw reservedForTraining(clash);
  }

  /** VEHICLE_IN_TRAINING while a session is running with the vehicle. */
  async assertNotInTraining(
    tenantId: string,
    vehicleId: string,
  ): Promise<void> {
    const live = (await this.trainingUses(tenantId, [vehicleId])).find(
      (use) => use.live,
    );
    if (live) {
      throw new AppError(
        'CONFLICT',
        'VEHICLE_IN_TRAINING',
        'The vehicle is in a running practical training session; it must be completed first',
      );
    }
  }

  /** Retire/transfer: nothing running and nothing still planned. */
  async assertNoTraining(tenantId: string, vehicleId: string): Promise<void> {
    await this.assertNotInTraining(tenantId, vehicleId);
    const now = this.clock.now();
    const planned = (await this.trainingUses(tenantId, [vehicleId])).find(
      (use) => use.scheduledEndAt > now,
    );
    if (planned) throw reservedForTraining(planned);
  }

  /**
   * Makes a loan/rental change for a locked vehicle and refuses it
   * (rolling back the caller's transaction) when it takes the vehicle away
   * from the branch of a training session that could have used it before.
   */
  async keepingTraining<T>(
    vehicle: { tenantId: string; id: string; homeBranchId: string | null },
    change: () => Promise<T>,
  ): Promise<T> {
    const now = this.clock.now();
    const uses = (await this.trainingUses(vehicle.tenantId, [vehicle.id]))
      // A planned session whose time has passed no longer needs the vehicle.
      .filter((use) => use.live || use.scheduledEndAt > now);
    if (uses.length === 0) return change();
    const held = async () => {
      const open = await this.open(vehicle.tenantId, vehicle.id);
      return uses.filter((use) =>
        heldThroughout(
          vehicle.homeBranchId,
          open,
          use.branchId,
          trainingPeriod(use, now),
          now,
        ),
      );
    };
    const before = await held();
    const result = await change();
    const after = new Set((await held()).map((use) => use.sessionId));
    const lost = before.find((use) => !after.has(use.sessionId));
    if (lost) throw reservedForTraining(lost);
    return result;
  }

  /** Branches that have (or had) the vehicle on a handed-over rental-in. */
  rentalInBranchIds(tenantId: string, vehicleId: string): Promise<string[]> {
    return this.bookings.rentalInBranchIds(tenantId, vehicleId);
  }

  history(
    tenantId: string,
    vehicleId: string,
    filter: { status?: BookingStatus },
    page: { page: number; pageSize: number },
  ): Promise<{ items: VehicleBooking[]; total: number }> {
    return this.bookings.listForVehicle(tenantId, vehicleId, filter, page);
  }
}

/** Times only: the session may belong to a branch the actor can't see. */
function reservedForTraining(use: TrainingUse): AppError {
  return new AppError(
    'CONFLICT',
    'VEHICLE_RESERVED_FOR_TRAINING',
    `The vehicle is reserved for practical training from ` +
      `${use.scheduledStartAt.toISOString()} to ${use.scheduledEndAt.toISOString()}`,
    {
      scheduledStartAt: use.scheduledStartAt,
      scheduledEndAt: use.scheduledEndAt,
    },
  );
}
