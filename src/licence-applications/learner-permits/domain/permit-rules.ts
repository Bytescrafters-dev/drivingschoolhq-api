import { AppError } from '../../../common/errors/app-error.js';
import type { LearnerPeriodContinuity } from '../../../generated/prisma/enums.js';

/**
 * Structural rules for recorded permits and entitlements (Chunk 13A/B).
 * They reject impossible combinations, never legitimate later endorsements,
 * historical (even expired) permits or confirmed earlier learner periods.
 */

export interface EntitlementInput {
  applicationVehicleClassId: string;
  entitlementIssuedDate: Date;
  entitlementExpiryDate?: Date | null;
  continuity?: LearnerPeriodContinuity | null;
  recognisedLearnerSinceDate?: Date | null;
  continuityReference?: string | null;
  officialRestrictions?: string | null;
  notes?: string | null;
}

export interface EntitlementValues {
  applicationVehicleClassId: string;
  entitlementIssuedDate: Date;
  entitlementExpiryDate: Date | null;
  continuity: LearnerPeriodContinuity;
  recognisedLearnerSinceDate: Date | null;
  continuityReference: string | null;
  officialRestrictions: string | null;
  notes: string | null;
}

/**
 * The document's own dates: issued on or before today (an unissued future
 * document is not an issued permit) and expiring after its issue date.
 */
export function assertPermitDates(
  issuedDate: Date,
  expiryDate: Date,
  today: Date,
): void {
  if (issuedDate > today) {
    throw new AppError(
      'BAD_REQUEST',
      'LEARNER_PERMIT_ISSUE_DATE_IN_FUTURE',
      'A permit can only be recorded once it has been issued',
    );
  }
  if (expiryDate <= issuedDate) {
    throw invalidRange('The expiry date must be after the issue date');
  }
}

/**
 * Normalizes one entitlement against its document. The class issue date
 * may be later than the document (an endorsement) or today (an official
 * future effective date: NOT_YET_VALID), but not after the document expires;
 * a class expiry can't extend the document. Continuity defaults to a new
 * learner period from the class issue date; an earlier recognised start
 * needs CONTINUED with a reference; UNCONFIRMED leaves it unknown.
 */
export function entitlementValues(
  input: EntitlementInput,
  permit: { issuedDate: Date; expiryDate: Date },
): EntitlementValues {
  const issued = input.entitlementIssuedDate;
  const expiry = input.entitlementExpiryDate ?? null;
  if (issued > permit.expiryDate) {
    throw invalidRange(
      'A class entitlement cannot start after the permit expires',
    );
  }
  if (expiry && expiry < issued) {
    throw invalidRange('A class expiry cannot be before its issue date');
  }
  if (expiry && expiry > permit.expiryDate) {
    throw invalidRange("A class expiry cannot extend the permit's expiry");
  }
  const continuity = input.continuity ?? 'NEW_PERIOD';
  const recognised = input.recognisedLearnerSinceDate ?? null;
  const reference = optional(input.continuityReference);
  let since: Date | null;
  switch (continuity) {
    case 'NEW_PERIOD':
      if (recognised && recognised.getTime() !== issued.getTime()) {
        throw invalidContinuity(
          'A new learner period starts on the class issue date; use CONTINUED for an earlier recognised start',
        );
      }
      since = issued;
      break;
    case 'CONTINUED':
      if (!recognised || !reference) {
        throw invalidContinuity(
          'A continued learner period needs the recognised start date and the DMT confirmation reference',
        );
      }
      if (recognised > issued) {
        throw invalidContinuity(
          'The recognised learner period cannot start after the class issue date',
        );
      }
      since = recognised;
      break;
    case 'UNCONFIRMED':
      if (recognised) {
        throw invalidContinuity(
          'An unconfirmed learner period has no recognised start date yet',
        );
      }
      since = null;
      break;
  }
  return {
    applicationVehicleClassId: input.applicationVehicleClassId,
    entitlementIssuedDate: issued,
    entitlementExpiryDate: expiry,
    continuity,
    recognisedLearnerSinceDate: since,
    continuityReference: continuity === 'NEW_PERIOD' ? null : reference,
    officialRestrictions: optional(input.officialRestrictions),
    notes: optional(input.notes),
  };
}

/** Distinct classes, at least one. */
export function assertDistinctClasses(ids: string[]): void {
  if (ids.length === 0) {
    throw new AppError(
      'BAD_REQUEST',
      'LEARNER_PERMIT_CLASSES_REQUIRED',
      'Select at least one class the permit covers',
    );
  }
  if (new Set(ids).size !== ids.length) {
    throw new AppError(
      'BAD_REQUEST',
      'LEARNER_PERMIT_DUPLICATE_CLASS',
      'Each class can be listed once',
    );
  }
}

function invalidRange(message: string): AppError {
  return new AppError(
    'BAD_REQUEST',
    'LEARNER_PERMIT_INVALID_DATE_RANGE',
    message,
  );
}

function invalidContinuity(message: string): AppError {
  return new AppError(
    'BAD_REQUEST',
    'LEARNER_PERMIT_INVALID_CONTINUITY',
    message,
  );
}

function optional(value: string | null | undefined): string | null {
  return value?.trim() || null;
}

/** A class already has a current entitlement (also the DB index backstop). */
export function duplicateCurrent(): AppError {
  return new AppError(
    'CONFLICT',
    'LEARNER_PERMIT_DUPLICATE_CURRENT_ENTITLEMENT',
    'This class already has a current learner permit entitlement; record a subsequent permit instead',
  );
}
