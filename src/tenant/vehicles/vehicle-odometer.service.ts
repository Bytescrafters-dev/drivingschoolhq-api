import { Inject, Injectable } from '@nestjs/common';
import {
  type NewOdometerReading,
  type OdometerReading,
  VEHICLE_REPOSITORY,
  type Vehicle,
  type VehicleRepository,
} from './interfaces/vehicle.repository.js';
import { assertNextReading } from './odometer-rules.js';

/**
 * The one way a new latest reading enters a vehicle's odometer history
 * (manual, loan/rental handovers and returns, training sessions).
 */
@Injectable()
export class VehicleOdometerService {
  constructor(
    @Inject(VEHICLE_REPOSITORY) private readonly vehicles: VehicleRepository,
  ) {}

  /**
   * For a locked vehicle: never below the current km (or `minKm`), never
   * before the latest reading. Updates the current odometer.
   */
  async record(
    vehicle: Vehicle,
    reading: Omit<NewOdometerReading, 'tenantId' | 'vehicleId'>,
    minKm?: number | null,
  ): Promise<OdometerReading> {
    const latest = await this.vehicles.latestOdometerReading(
      vehicle.tenantId,
      vehicle.id,
    );
    assertNextReading({
      readingKm: reading.readingKm,
      recordedAt: reading.recordedAt,
      currentKm: vehicle.currentOdometerKm,
      latestReadingAt: latest?.recordedAt ?? null,
      minKm,
    });
    return this.vehicles.recordOdometer({
      ...reading,
      tenantId: vehicle.tenantId,
      vehicleId: vehicle.id,
    });
  }
}
