/** How one free-text search is matched against customer fields. */
export interface CustomerSearchTerms {
  /**
   * Uppercased, without spaces/hyphens: prefix of NIC and passport. Null for
   * very short input (2 digits would match every NIC, all start 19/20).
   */
  identifier: string | null;
  /** The same prefix typed in the old NIC format, as a 12-digit key prefix. */
  oldNicKeyPrefix: string | null;
  /** Uppercased, without spaces: part of the customer number (CUS-000012). */
  customerNumber: string | null;
  /** Prefix of the stored E.164 phone, when the text looks like a phone. */
  phonePrefix: string | null;
  /** Case-insensitive contains-match on the names. */
  text: string;
}

export const MIN_SEARCH_LENGTH = 2;
export const MIN_IDENTIFIER_SEARCH_LENGTH = 3;

/**
 * Normalises search text the same way the fields are stored, so "077 123"
 * finds +94771234567, "n123" finds passport N1234567 and "91234" finds a NIC
 * stored as 199123405678.
 */
export function customerSearchTerms(raw: string): CustomerSearchTerms | null {
  const text = raw.trim();
  if (text.length < MIN_SEARCH_LENGTH) return null;
  const compact = text.replace(/[\s-]+/g, '').toUpperCase();
  const longEnough = compact.length >= MIN_IDENTIFIER_SEARCH_LENGTH;
  const digits = text.replace(/[\s\-()]/g, '');
  let phonePrefix: string | null = null;
  if (/^\+\d{3,}$/.test(digits)) phonePrefix = digits;
  else if (/^0\d{2,}$/.test(digits)) phonePrefix = `+94${digits.slice(1)}`;
  else if (/^94\d{2,}$/.test(digits)) phonePrefix = `+${digits}`;
  else if (/^[1-9]\d{2,}$/.test(digits)) phonePrefix = `+94${digits}`;
  return {
    identifier: longEnough ? compact : null,
    oldNicKeyPrefix: longEnough ? oldNicKeyPrefix(compact) : null,
    customerNumber: longEnough ? text.replace(/\s+/g, '').toUpperCase() : null,
    phonePrefix,
    text,
  };
}

/** "91234" (old YYDDD…) → "1991234"; old serial digits shift past the 0. */
function oldNicKeyPrefix(value: string): string | null {
  const old = /^(\d{1,9})[VX]?$/.exec(value);
  if (!old) return null;
  const digits = old[1]!;
  return digits.length <= 5
    ? `19${digits}`
    : `19${digits.slice(0, 5)}0${digits.slice(5)}`;
}
