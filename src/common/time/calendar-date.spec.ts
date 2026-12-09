import {
  addCalendarMonths,
  addCalendarYears,
  businessToday,
  fullMonthsBetween,
  fullYearsBetween,
  parseIsoDate,
  toIsoDate,
} from './calendar-date.js';

const d = parseIsoDate;
const iso = toIsoDate;

describe('calendar dates', () => {
  it('evaluates today in Asia/Colombo (UTC+05:30)', () => {
    // 2026-10-15 19:00 UTC is already 2026-10-16 00:30 in Colombo.
    expect(toIsoDate(businessToday(new Date('2026-10-15T19:00:00Z')))).toBe(
      '2026-10-16',
    );
    expect(toIsoDate(businessToday(new Date('2026-10-15T18:29:00Z')))).toBe(
      '2026-10-15',
    );
  });

  it('round-trips ISO dates', () => {
    expect(toIsoDate(parseIsoDate('2026-02-28'))).toBe('2026-02-28');
  });

  it.each(['2026-02-30', '2026-13-01', '26-01-01', 'today'])(
    'rejects %s',
    (value) => {
      expect(() => parseIsoDate(value)).toThrow();
    },
  );
});

describe('calendar arithmetic', () => {
  it.each([
    ['2026-01-31', 1, '2026-02-28'],
    ['2028-01-31', 1, '2028-02-29'],
    ['2026-03-31', -1, '2026-02-28'],
    ['2026-11-15', 3, '2027-02-15'],
    ['2026-05-10', 24, '2028-05-10'],
    ['2026-02-15', -14, '2024-12-15'],
  ])('%s + %i months = %s', (from, months, expected) => {
    expect(iso(addCalendarMonths(d(from), months))).toBe(expected);
  });

  it('adds years with the same month-end clamp', () => {
    expect(iso(addCalendarYears(d('2004-02-29'), 1))).toBe('2005-02-28');
    expect(iso(addCalendarYears(d('2004-02-29'), 4))).toBe('2008-02-29');
  });

  it('counts whole years (ages), 29 February birthdays on 28 February', () => {
    expect(fullYearsBetween(d('2008-12-09'), d('2026-12-08'))).toBe(17);
    expect(fullYearsBetween(d('2008-12-08'), d('2026-12-08'))).toBe(18);
    expect(fullYearsBetween(d('2004-02-29'), d('2005-02-27'))).toBe(0);
    expect(fullYearsBetween(d('2004-02-29'), d('2005-02-28'))).toBe(1);
  });

  it('counts whole months', () => {
    expect(fullMonthsBetween(d('2024-06-15'), d('2026-06-14'))).toBe(23);
    expect(fullMonthsBetween(d('2024-06-15'), d('2026-06-15'))).toBe(24);
    expect(fullMonthsBetween(d('2026-01-31'), d('2026-02-28'))).toBe(1);
  });
});
