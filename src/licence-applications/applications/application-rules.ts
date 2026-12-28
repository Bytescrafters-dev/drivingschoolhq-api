import { AppError } from '../../common/errors/app-error.js';
import { parseIsoDate } from '../../common/time/calendar-date.js';
import { ApplicationColorLabel } from '../../generated/prisma/enums.js';
import type { ServingBlocker } from '../../tenant/branches/profile/branch-capability.service.js';

export interface ExistingLicenceInput {
  licenceNumber?: string | null;
  /** YYYY-MM-DD */
  currentCardIssuedAt?: string | null;
  /** YYYY-MM-DD */
  expiresAt?: string | null;
  classes?: { vehicleClassCode: string; firstObtainedAt?: string | null }[];
}

/** Uppercased, unique; throws on duplicates or an empty list. */
export function normalizeClassCodes(codes: readonly string[]): string[] {
  const normalized = codes.map((code) => code.trim().toUpperCase());
  const duplicated = normalized.filter((c, i) => normalized.indexOf(c) !== i);
  if (duplicated.length > 0) {
    throw new AppError(
      'BAD_REQUEST',
      'DUPLICATE_VEHICLE_CLASS',
      `Each vehicle class can be requested once (duplicated: ${[...new Set(duplicated)].join(', ')})`,
    );
  }
  if (normalized.length === 0) {
    throw new AppError(
      'BAD_REQUEST',
      'VEHICLE_CLASS_REQUIRED',
      'Request at least one vehicle class',
    );
  }
  return normalized;
}

/**
 * The requested classes as ids, in the version's (DMT) order. Each must be
 * allowed by the pinned version and served by the application's branch.
 */
export function resolveRequestedClasses(
  codes: readonly string[],
  allowed: readonly { id: string; code: string }[],
  blockers: ReadonlyMap<string, ServingBlocker | null>,
): string[] {
  const notAllowed = codes.filter((code) =>
    allowed.every((c) => c.code !== code),
  );
  if (notAllowed.length > 0) {
    throw new AppError(
      'BAD_REQUEST',
      'VEHICLE_CLASS_NOT_ALLOWED_FOR_APPLICATION_TYPE',
      `This application type does not allow: ${notAllowed.join(', ')}`,
      { vehicleClassCodes: notAllowed },
    );
  }
  const requested = allowed.filter((c) => codes.includes(c.code));
  if (
    requested.some((c) => blockers.get(c.id) === 'BRANCH_PROFILE_INCOMPLETE')
  ) {
    throw new AppError(
      'CONFLICT',
      'BRANCH_PROFILE_INCOMPLETE',
      'Record the branch driving-school licence in the branch profile first',
    );
  }
  const notOffered = requested.filter(
    (c) => blockers.get(c.id) === 'VEHICLE_CLASS_NOT_OFFERED',
  );
  if (notOffered.length > 0) {
    throw new AppError(
      'CONFLICT',
      'VEHICLE_CLASS_NOT_OFFERED_BY_BRANCH',
      `This branch does not offer: ${notOffered.map((c) => c.code).join(', ')}`,
      { vehicleClassCodes: notOffered.map((c) => c.code) },
    );
  }
  return requested.map((c) => c.id);
}

export interface ParsedExistingLicence {
  licenceNumber: string | null;
  currentCardIssuedAt: Date | null;
  expiresAt: Date | null;
  classes: { vehicleClassCode: string; firstObtainedAt: Date | null }[];
}

/**
 * Recorded evidence, not verification: every field may be unknown. Dates of
 * events can't be in the future, a card can't expire before it was issued
 * and a class can't predate the applicant's birth.
 */
export function parseExistingLicence(
  input: ExistingLicenceInput,
  today: Date,
  dateOfBirth: Date,
): ParsedExistingLicence {
  const issued = optionalDate(input.currentCardIssuedAt);
  const expires = optionalDate(input.expiresAt);
  if (issued && issued > today) {
    throw invalidLicence('The card issue date cannot be in the future');
  }
  if (issued && expires && expires < issued) {
    throw invalidLicence('The card cannot expire before it was issued');
  }
  const classes = (input.classes ?? []).map((c) => ({
    vehicleClassCode: c.vehicleClassCode.trim().toUpperCase(),
    firstObtainedAt: optionalDate(c.firstObtainedAt),
  }));
  const codes = classes.map((c) => c.vehicleClassCode);
  const duplicated = codes.filter((c, i) => codes.indexOf(c) !== i);
  if (duplicated.length > 0) {
    throw invalidLicence(
      `Each held class can be listed once (duplicated: ${[...new Set(duplicated)].join(', ')})`,
    );
  }
  for (const c of classes) {
    if (c.firstObtainedAt && c.firstObtainedAt > today) {
      throw invalidLicence(
        `${c.vehicleClassCode}: the date first obtained cannot be in the future`,
      );
    }
    if (c.firstObtainedAt && c.firstObtainedAt < dateOfBirth) {
      throw invalidLicence(
        `${c.vehicleClassCode}: the date first obtained is before the applicant's date of birth`,
      );
    }
  }
  const licenceNumber = input.licenceNumber?.trim() || null;
  return {
    licenceNumber,
    currentCardIssuedAt: issued,
    expiresAt: expires,
    classes,
  };
}

function optionalDate(value: string | null | undefined): Date | null {
  if (value === null || value === undefined || value === '') return null;
  try {
    return parseIsoDate(value);
  } catch {
    throw invalidLicence(`Invalid date: ${value}`);
  }
}

function invalidLicence(message: string): AppError {
  return new AppError('BAD_REQUEST', 'INVALID_EXISTING_LICENCE', message);
}

/** The DMT lodgement barcode format (digits; sample 16616916). */
export const DMT_BARCODE_PATTERN = /^\d{6,20}$/;

/**
 * Normalises a DMT barcode as typed or scanned: trims and drops inner
 * spaces, then requires 6–20 digits (kept as text so leading zeros survive).
 */
export function normalizeDmtBarcode(raw: string): string {
  const value = raw.replace(/\s+/g, '');
  if (!DMT_BARCODE_PATTERN.test(value)) {
    throw new AppError(
      'BAD_REQUEST',
      'INVALID_DMT_BARCODE',
      'The DMT barcode must be 6–20 digits',
    );
  }
  return value;
}

/**
 * The lodgement after a change: a barcode is only issued at lodgement, so it
 * needs a lodged date (setting one without, or clearing the date under one).
 */
export function assertDmtLodgement(
  date: Date | null,
  barcode: string | null,
): void {
  if (barcode !== null && date === null) {
    throw new AppError(
      'BAD_REQUEST',
      'DMT_BARCODE_REQUIRES_DATE',
      'Record the date lodged with the DMT before (or with) its barcode',
    );
  }
}

/**
 * Another application in the school already holds the barcode. Its number is
 * only given when the actor can see that application.
 */
export function dmtBarcodeAlreadyUsed(
  applicationNumber: string | null,
): AppError {
  return new AppError(
    'CONFLICT',
    'DMT_BARCODE_ALREADY_USED',
    applicationNumber
      ? `This DMT barcode is already recorded on application ${applicationNumber}`
      : 'This DMT barcode is already recorded on another application',
    applicationNumber ? { applicationNumber } : undefined,
  );
}

/** The colour labels in their canonical (display) order. */
export const APPLICATION_COLOR_LABELS: readonly ApplicationColorLabel[] =
  Object.values(ApplicationColorLabel);

/**
 * The label set with `color` selected or not: distinct, in canonical order.
 * Idempotent (selecting a set colour or clearing an absent one is a no-op).
 */
export function withColorLabel(
  current: readonly ApplicationColorLabel[],
  color: ApplicationColorLabel,
  selected: boolean,
): ApplicationColorLabel[] {
  return APPLICATION_COLOR_LABELS.filter((c) =>
    c === color ? selected : current.includes(c),
  );
}
