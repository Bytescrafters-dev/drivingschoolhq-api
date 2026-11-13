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
  occupiedPeriod,
  type Period,
} from './booking-period.js';
import {
  VEHICLE_BOOKING_REPOSITORY,
  type VehicleBooking,
  type VehicleBookingRepository,
} from './interfaces/vehicle-booking.repository.js';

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
 */
@Injectable()
export class VehicleAvailabilityService {
  constructor(
    @Inject(VEHICLE_BOOKING_REPOSITORY)
    private readonly bookings: VehicleBookingRepository,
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
