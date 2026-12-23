import type { TrainingUse } from '../booking-period.js';

export const VEHICLE_TRAINING_USE_REPOSITORY = Symbol(
  'VEHICLE_TRAINING_USE_REPOSITORY',
);

/**
 * Practical training sessions that hold a vehicle, as the vehicle side sees
 * them (read-only: the training module owns sessions). Tenant-wide, so a
 * vehicle is never promised twice across branches.
 */
export interface VehicleTrainingUseRepository {
  /** SCHEDULED and IN_PROGRESS sessions of the vehicles, by start. */
  openForVehicles(
    tenantId: string,
    vehicleIds: string[],
  ): Promise<TrainingUse[]>;
}
