import { createHash } from 'node:crypto';
import { AppError } from '../../../common/errors/app-error.js';

/**
 * Something staff may knowingly go ahead with when scheduling (e.g. training
 * not finished, medical not cleared). Hard blockers are ordinary errors and
 * can never be acknowledged.
 */
export interface PracticalTestWarning {
  code: string;
  applicationVehicleClassId: string;
  vehicleClassCode: string;
  message: string;
}

/** The client's answer to a PRACTICAL_TEST_ACKNOWLEDGEMENT_REQUIRED response. */
export interface WarningAcknowledgement {
  warnings: string[];
  fingerprint: string;
}

/** Bound to one operation, its targets and the exact current facts. */
export function warningsFingerprint(
  operation: string,
  targetIds: readonly string[],
  facts: unknown,
  warnings: readonly PracticalTestWarning[],
): string {
  const keys = warnings
    .map((w) => `${w.applicationVehicleClassId}:${w.code}`)
    .sort();
  return createHash('sha256')
    .update(JSON.stringify([operation, [...targetIds].sort(), facts, keys]))
    .digest('hex');
}

/**
 * Refuses until the current warnings are acknowledged. Recomputed inside the
 * transaction, so an answer given for other facts doesn't count.
 */
export function assertAcknowledged(
  operation: string,
  targetIds: readonly string[],
  facts: unknown,
  warnings: readonly PracticalTestWarning[],
  answer: WarningAcknowledgement | null | undefined,
): void {
  if (warnings.length === 0) return;
  const fingerprint = warningsFingerprint(
    operation,
    targetIds,
    facts,
    warnings,
  );
  const accepted = new Set(answer?.warnings ?? []);
  const missing = warnings.some((w) => !accepted.has(w.code));
  if (!missing && answer?.fingerprint === fingerprint) return;
  const changed = answer !== null && answer !== undefined;
  throw new AppError(
    'CONFLICT',
    changed
      ? 'PRACTICAL_TEST_WARNINGS_CHANGED'
      : 'PRACTICAL_TEST_ACKNOWLEDGEMENT_REQUIRED',
    changed
      ? 'The warnings changed since they were reviewed: review them again'
      : 'Review and acknowledge the warnings to continue',
    { acknowledgementRequired: true, warnings, fingerprint },
  );
}
