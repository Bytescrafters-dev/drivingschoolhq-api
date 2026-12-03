/** Stored passport form: uppercase letters and digits only. */
export const PASSPORT_PATTERN = /^[A-Z0-9]{5,20}$/;

/**
 * Normalises a passport number for storage and comparison: uppercase, with
 * spaces and hyphens removed. Independent from NIC rules. Returns null when
 * the result is not 5–20 letters/digits.
 */
export function normalizePassport(raw: string): string | null {
  const passport = raw.replace(/[\s-]+/g, '').toUpperCase();
  return PASSPORT_PATTERN.test(passport) ? passport : null;
}
