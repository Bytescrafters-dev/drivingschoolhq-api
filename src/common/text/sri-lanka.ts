/** Canonical Sri Lankan phone form stored in the database (enforced by CHECKs). */
export const SRI_LANKAN_PHONE_PATTERN = /^\+94[1-9]\d{8}$/;

/** Sri Lankan NIC: old (9 digits + V/X) or new (12 digits) format, uppercased. */
export const NIC_PATTERN = /^(\d{9}[VX]|\d{12})$/;

/**
 * Normalises a Sri Lankan phone number to +94XXXXXXXXX. Accepts the local
 * (0771234567), short (771234567) and international (94…/+94…) forms with
 * optional spaces, dashes or parentheses. Returns null when it is not valid.
 */
export function normalizeSriLankanPhone(raw: string): string | null {
  const compact = raw.replace(/[\s\-()]/g, '');
  const match = /^(?:\+94|94|0)?([1-9]\d{8})$/.exec(compact);
  return match ? `+94${match[1]}` : null;
}

/** Trims and uppercases a NIC. Returns null when it is not a valid format. */
export function normalizeNic(raw: string): string | null {
  const nic = raw.trim().toUpperCase();
  return NIC_PATTERN.test(nic) ? nic : null;
}

/** Day-of-year lengths of the NIC calendar: February always has 29 days. */
const NIC_MONTH_DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const FEMALE_DAY_OFFSET = 500;

export interface ParsedNic {
  /** Trimmed, uppercased, without spaces: the value shown to users. */
  display: string;
  /**
   * Canonical 12-digit form used for comparison, so the old (9 digits + V/X)
   * and new (12 digits) numbers of one person match.
   */
  key: string;
  gender: 'MALE' | 'FEMALE';
  /**
   * Encoded birth date ("YYYY-MM-DD"), or null when the NIC day is 29
   * February in a non-leap year.
   */
  birthDate: string | null;
}

/**
 * Parses a Sri Lankan NIC. Old format YYDDDSSSC + V/X; new format YYYYDDDSSSSC.
 * DDD is the day of birth in a fixed 366-day calendar (1 March = day 61 in
 * every year), plus 500 for women. Old numbers convert to the new form as
 * "19" + YY + DDD + "0" + SSSC. Returns null when the number is invalid,
 * including impossible days (0, 367–500, 867+).
 */
export function parseNic(raw: string): ParsedNic | null {
  const display = raw.replace(/\s+/g, '').toUpperCase();
  let key: string;
  const old = /^(\d{2})(\d{3})(\d{4})[VX]$/.exec(display);
  if (old) {
    key = `19${old[1]}${old[2]}0${old[3]}`;
  } else if (/^(19|20)\d{10}$/.test(display)) {
    key = display;
  } else {
    return null;
  }
  const year = Number(key.slice(0, 4));
  let day = Number(key.slice(4, 7));
  const gender = day > FEMALE_DAY_OFFSET ? 'FEMALE' : 'MALE';
  if (gender === 'FEMALE') day -= FEMALE_DAY_OFFSET;
  if (day < 1 || day > 366) return null;
  return { display, key, gender, birthDate: nicBirthDate(year, day) };
}

function nicBirthDate(year: number, dayOfYear: number): string | null {
  let month = 0;
  let day = dayOfYear;
  while (day > NIC_MONTH_DAYS[month]!) {
    day -= NIC_MONTH_DAYS[month]!;
    month += 1;
  }
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  if (month === 1 && day === 29 && !leap) return null;
  const pad = (n: number, width: number) => String(n).padStart(width, '0');
  return `${pad(year, 4)}-${pad(month + 1, 2)}-${pad(day, 2)}`;
}
