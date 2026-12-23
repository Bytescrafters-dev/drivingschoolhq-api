import { createHash } from 'node:crypto';
import { AppError } from '../../../common/errors/app-error.js';
import { TenantAuditAction } from '../../../tenant/audit/common/tenant-audit-action.js';

export type TrainingWarningCode =
  | 'INSTRUCTOR_SCHEDULE_OVERLAP'
  | 'APPLICANT_SCHEDULE_OVERLAP'
  | 'SESSION_CAPACITY_EXCEEDED'
  | 'CAPACITY_BELOW_ENROLMENT'
  | 'CAPACITY_INCREASED_AFTER_ACCEPTANCE'
  | 'DRIVING_READINESS_REVIEW'
  | 'UNUSUAL_START_TIME';

/**
 * Something staff may knowingly go ahead with. Hard conflicts are ordinary
 * errors with their own codes and can never be acknowledged.
 */
export interface TrainingWarning {
  code: TrainingWarningCode;
  message: string;
  /** What the caller may see. */
  details: Record<string, unknown>;
  /** The full facts behind it (never returned): what the fingerprint covers. */
  facts: unknown;
}

/** The client's answer to a TRAINING_ACKNOWLEDGEMENT_REQUIRED response. */
export interface WarningAcknowledgement {
  warnings: string[];
  fingerprint: string;
}

/** Bound to one operation on one target and to the exact current facts. */
export function warningsFingerprint(
  operation: string,
  targetIds: readonly string[],
  warnings: readonly TrainingWarning[],
): string {
  const facts = warnings
    .map((w) => JSON.stringify([w.code, w.facts]))
    .sort((a, b) => (a < b ? -1 : 1));
  return createHash('sha256')
    .update(JSON.stringify([operation, targetIds, facts]))
    .digest('hex');
}

/**
 * Refuses the operation until its current warnings are acknowledged. The
 * warnings are recomputed inside the transaction, so an answer given for
 * other facts (or another operation) doesn't count.
 */
export function assertAcknowledged(
  operation: string,
  targetIds: readonly string[],
  warnings: readonly TrainingWarning[],
  answer: WarningAcknowledgement | null | undefined,
): void {
  if (warnings.length === 0) return;
  const fingerprint = warningsFingerprint(operation, targetIds, warnings);
  const accepted = new Set(answer?.warnings ?? []);
  const missing = warnings.some((w) => !accepted.has(w.code));
  if (!missing && answer?.fingerprint === fingerprint) return;
  const changed = answer !== null && answer !== undefined;
  throw new AppError(
    'CONFLICT',
    changed ? 'TRAINING_WARNINGS_CHANGED' : 'TRAINING_ACKNOWLEDGEMENT_REQUIRED',
    changed
      ? 'The warnings changed since they were reviewed: review them again'
      : 'Review and acknowledge the warnings to continue',
    {
      acknowledgementRequired: true,
      warnings: warnings.map(({ code, message, details }) => ({
        code,
        message,
        ...details,
      })),
      fingerprint,
    },
  );
}

/** Audit entry for the warnings someone went ahead with. */
export function acknowledgedEntry(
  operation: string,
  warnings: readonly TrainingWarning[],
) {
  return {
    action: TenantAuditAction.TRAINING_WARNINGS_ACKNOWLEDGED,
    metadata: {
      operation,
      warnings: warnings.map((w) => ({ code: w.code, facts: w.facts })),
    },
  };
}
