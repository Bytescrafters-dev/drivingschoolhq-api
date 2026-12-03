import { AppError } from '../common/errors/app-error.js';
import { normalizePassport } from '../common/text/passport.js';
import { parseNic, type ParsedNic } from '../common/text/sri-lanka.js';
import { toIsoDate } from '../common/time/calendar-date.js';
import type {
  DrivingConditionType,
  Gender,
} from '../generated/prisma/enums.js';
import type {
  CustomerIdentity,
  DrivingCondition,
} from './interfaces/customer.repository.js';

/** Identity as typed by staff; null clears a value on update. */
export interface IdentityInput {
  nicNumber?: string | null;
  passportNumber?: string | null;
  passportCountry?: string | null;
}

export interface CustomerWarning {
  code: 'NIC_DOB_MISMATCH' | 'NIC_GENDER_MISMATCH';
  message: string;
}

/** Duplicate identity; `details` names the existing customer of this school. */
export function nicTaken(details?: Record<string, unknown>): AppError {
  return new AppError(
    'CONFLICT',
    'CUSTOMER_NIC_ALREADY_EXISTS',
    'A customer with this NIC is already registered at this school',
    details,
  );
}

export function passportTaken(details?: Record<string, unknown>): AppError {
  return new AppError(
    'CONFLICT',
    'CUSTOMER_PASSPORT_ALREADY_EXISTS',
    'A customer with this passport is already registered at this school',
    details,
  );
}

export function invalidIdentity(message: string): AppError {
  return new AppError('BAD_REQUEST', 'INVALID_CUSTOMER_IDENTITY', message);
}

/** NIC (old or new format) or throws INVALID_CUSTOMER_IDENTITY. */
export function requireNic(raw: string): ParsedNic {
  const nic = parseNic(raw);
  if (!nic) {
    throw invalidIdentity(
      'The NIC must be 9 digits followed by V/X, or 12 digits, with a valid birth day',
    );
  }
  return nic;
}

function requirePassport(raw: string): string {
  const passport = normalizePassport(raw);
  if (!passport) {
    throw invalidIdentity('The passport number must be 5–20 letters or digits');
  }
  return passport;
}

/**
 * Applies typed identity changes to the current identity (null on create)
 * and enforces: at least one of NIC/passport; a passport always has its
 * issuing country. Values are normalized for storage and comparison.
 */
export function resolveIdentity(
  current: CustomerIdentity | null,
  input: IdentityInput,
): CustomerIdentity {
  // Only the identity fields: `current` may be a whole customer record.
  const next: CustomerIdentity = {
    nicNumber: current?.nicNumber ?? null,
    nicKey: current?.nicKey ?? null,
    passportNumber: current?.passportNumber ?? null,
    passportCountry: current?.passportCountry ?? null,
  };
  if (input.nicNumber !== undefined) {
    const nic = input.nicNumber === null ? null : requireNic(input.nicNumber);
    next.nicNumber = nic?.display ?? null;
    next.nicKey = nic?.key ?? null;
  }
  if (input.passportNumber !== undefined) {
    next.passportNumber =
      input.passportNumber === null
        ? null
        : requirePassport(input.passportNumber);
  }
  if (input.passportCountry !== undefined) {
    next.passportCountry = input.passportCountry;
  }
  if (next.passportNumber === null) {
    if (input.passportCountry) {
      throw invalidIdentity('A passport country needs a passport number');
    }
    next.passportCountry = null;
  } else if (next.passportCountry === null) {
    throw new AppError(
      'BAD_REQUEST',
      'PASSPORT_COUNTRY_REQUIRED',
      'Select the country that issued the passport',
    );
  }
  if (next.nicKey === null && next.passportNumber === null) {
    throw new AppError(
      'BAD_REQUEST',
      'CUSTOMER_IDENTITY_REQUIRED',
      'Enter a NIC or a passport number',
    );
  }
  return next;
}

/**
 * Compares the birth date and gender encoded in the NIC with what staff
 * entered. Mismatches are warnings only: the save goes through.
 */
export function nicWarnings(
  nicNumber: string | null,
  dateOfBirth: Date,
  gender: Gender,
): CustomerWarning[] {
  const nic = nicNumber ? parseNic(nicNumber) : null;
  if (!nic) return [];
  const warnings: CustomerWarning[] = [];
  if (nic.birthDate !== null && nic.birthDate !== toIsoDate(dateOfBirth)) {
    warnings.push({
      code: 'NIC_DOB_MISMATCH',
      message: `The NIC gives a birth date of ${nic.birthDate}; check the NIC and date of birth`,
    });
  }
  if (nic.gender !== gender) {
    warnings.push({
      code: 'NIC_GENDER_MISMATCH',
      message: `The NIC belongs to a ${nic.gender === 'FEMALE' ? 'woman' : 'man'}; check the NIC and gender`,
    });
  }
  return warnings;
}

/** At least one condition means the special DMT/medical workflow may apply. */
export function requiresSpecialDrivingAssessment(
  conditions: readonly DrivingCondition[],
): boolean {
  return conditions.length > 0;
}

/** Trims notes, drops blank ones, rejects a type given twice. */
export function normalizeConditions(
  conditions: readonly { type: DrivingConditionType; note?: string | null }[],
): DrivingCondition[] {
  const seen = new Set<DrivingConditionType>();
  return conditions.map(({ type, note }) => {
    if (seen.has(type)) {
      throw new AppError(
        'BAD_REQUEST',
        'DUPLICATE_DRIVING_CONDITION',
        `${type} is listed more than once`,
      );
    }
    seen.add(type);
    return { type, note: note?.trim() || null };
  });
}

export interface ConditionChanges {
  added: DrivingConditionType[];
  removed: DrivingConditionType[];
  noteChanged: DrivingConditionType[];
}

/** Types only: notes are never copied into the audit log. */
export function diffConditions(
  before: readonly DrivingCondition[],
  after: readonly DrivingCondition[],
): ConditionChanges {
  const old = new Map(before.map((c) => [c.type, c.note]));
  const next = new Map(after.map((c) => [c.type, c.note]));
  return {
    added: [...next.keys()].filter((t) => !old.has(t)),
    removed: [...old.keys()].filter((t) => !next.has(t)),
    noteChanged: [...next.keys()].filter(
      (t) => old.has(t) && old.get(t) !== next.get(t),
    ),
  };
}

/** Last four characters only, for audit metadata. */
export function maskIdentifier(value: string | null): string | null {
  return value === null ? null : `***${value.slice(-4)}`;
}

export function formatCustomerNumber(sequence: number): string {
  return `CUS-${String(sequence).padStart(6, '0')}`;
}
