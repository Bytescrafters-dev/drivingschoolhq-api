import { AppError } from '../../common/errors/app-error.js';

/**
 * Sri Lankan registration numbers, without the province prefix:
 * SERIES-NUMBER where SERIES is 1–3 letters (GM, YL, CAA, SRI) or 1–3 digits
 * (65, 250) and NUMBER is 1–4 digits.
 *
 * Accepted separators: a hyphen, spaces, or none. A digit series must be
 * separated from its number, otherwise "651234" could be 65-1234 or 651-234.
 */
const LETTER_SERIES = /^([A-Z]{1,3})\s*-?\s*(\d{1,4})$/;
const DIGIT_SERIES = /^(\d{1,3})(?:\s*-\s*|\s+)(\d{1,4})$/;

/**
 * The canonical "SERIES-NUMBER" form (e.g. "caa 3250" → "CAA-3250"), or
 * null when the value is not a registration number.
 */
export function normalizeRegistrationNumber(value: string): string | null {
  const input = value.trim().toUpperCase();
  const match = LETTER_SERIES.exec(input) ?? DIGIT_SERIES.exec(input);
  return match ? `${match[1]}-${match[2]}` : null;
}

/** Throws 400 INVALID_REGISTRATION_NUMBER for anything unrecognised. */
export function parseRegistrationNumber(value: string): string {
  const normalized = normalizeRegistrationNumber(value);
  if (!normalized) {
    throw new AppError(
      'BAD_REQUEST',
      'INVALID_REGISTRATION_NUMBER',
      'Enter the registration number without the province, e.g. CAA-3250, GM-1234 or 65-1234',
    );
  }
  return normalized;
}
