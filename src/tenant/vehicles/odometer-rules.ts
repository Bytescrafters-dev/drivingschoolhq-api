import { AppError } from '../../common/errors/app-error.js';

/** Allowed clock skew for "now" timestamps sent by a client. */
export const FUTURE_TOLERANCE_MS = 5 * 60 * 1000;

/** Rejects a client-supplied time later than now (plus clock skew). */
export function assertNotInFuture(
  at: Date,
  now: Date,
  code: string,
  message: string,
): void {
  if (at.getTime() > now.getTime() + FUTURE_TOLERANCE_MS) {
    throw new AppError('BAD_REQUEST', code, message);
  }
}

/**
 * The rule for a new latest odometer reading: never below the current
 * snapshot (or `minKm`, e.g. the handover km), never dated before the latest
 * reading. Mistakes are fixed with an audited correction instead.
 */
export function assertNextReading(input: {
  readingKm: number;
  recordedAt: Date;
  currentKm: number | null;
  latestReadingAt: Date | null;
  minKm?: number | null;
}): void {
  const floor = Math.max(input.currentKm ?? 0, input.minKm ?? 0);
  if (
    (input.currentKm !== null || input.minKm != null) &&
    input.readingKm < floor
  ) {
    throw new AppError(
      'CONFLICT',
      'ODOMETER_DECREASE',
      `The odometer cannot go below ${floor} km; record a correction instead`,
    );
  }
  if (
    input.latestReadingAt &&
    input.recordedAt.getTime() < input.latestReadingAt.getTime()
  ) {
    throw new AppError(
      'CONFLICT',
      'ODOMETER_OUT_OF_ORDER',
      'A reading cannot be dated before the latest recorded reading',
    );
  }
}
