/**
 * Calendar dates (Prisma `@db.Date`) are represented as Date objects at UTC
 * midnight. The business operates in Sri Lanka, so "today" is evaluated in
 * Asia/Colombo.
 */
export const BUSINESS_TIME_ZONE = 'Asia/Colombo';

export const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const formatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: BUSINESS_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** Today's calendar date in Asia/Colombo for the given instant. */
export function businessToday(now: Date): Date {
  return parseIsoDate(formatter.format(now));
}

/** Parses "YYYY-MM-DD" into a UTC-midnight Date; throws on invalid dates. */
export function parseIsoDate(value: string): Date {
  const date = new Date(`${value}T00:00:00.000Z`);
  if (
    !ISO_DATE_PATTERN.test(value) ||
    Number.isNaN(date.getTime()) ||
    toIsoDate(date) !== value
  ) {
    throw new Error(`Invalid calendar date: ${value}`);
  }
  return date;
}

/** Formats a UTC-midnight Date as "YYYY-MM-DD". */
export function toIsoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/**
 * Adds calendar months to a calendar date, clamping to the last day of the
 * target month (31 Jan + 1 month = 28/29 Feb) rather than overflowing.
 */
export function addCalendarMonths(date: Date, months: number): Date {
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth() + months;
  const targetYear = year + Math.floor(month / 12);
  const targetMonth = ((month % 12) + 12) % 12;
  const lastDay = new Date(
    Date.UTC(targetYear, targetMonth + 1, 0),
  ).getUTCDate();
  return new Date(
    Date.UTC(targetYear, targetMonth, Math.min(date.getUTCDate(), lastDay)),
  );
}

export function addCalendarYears(date: Date, years: number): Date {
  return addCalendarMonths(date, years * 12);
}

/**
 * Whole calendar years from `from` to `on` (an age). A 29 February birthday
 * counts on 28 February in non-leap years (the same clamp as above).
 */
export function fullYearsBetween(from: Date, on: Date): number {
  let years = on.getUTCFullYear() - from.getUTCFullYear();
  if (addCalendarYears(from, years) > on) years -= 1;
  return years;
}

/** Whole calendar months from `from` to `on` (clamped month ends). */
export function fullMonthsBetween(from: Date, on: Date): number {
  let months =
    (on.getUTCFullYear() - from.getUTCFullYear()) * 12 +
    (on.getUTCMonth() - from.getUTCMonth());
  if (addCalendarMonths(from, months) > on) months -= 1;
  return months;
}
