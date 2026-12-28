import { parseIsoDate } from '../../common/time/calendar-date.js';
import { expectAppError } from '../../../test/support/fakes.js';
import {
  assertDmtLodgement,
  normalizeClassCodes,
  normalizeDmtBarcode,
  parseExistingLicence,
  resolveRequestedClasses,
  withColorLabel,
} from './application-rules.js';
import { parseLabelFilter } from './dto/licence-application.dto.js';

const ALLOWED = [
  { id: 'a1', code: 'A1' },
  { id: 'a', code: 'A' },
  { id: 'b1', code: 'B1' },
  { id: 'b', code: 'B' },
];
const TODAY = parseIsoDate('2026-12-07');

/** Runs fn and expects it to throw the AppError code. */
const rejects = (fn: () => unknown, code: string) =>
  expectAppError(Promise.resolve().then(fn), code);
const DOB = parseIsoDate('1995-03-10');

describe('normalizeClassCodes', () => {
  it('uppercases and rejects duplicates or an empty list', async () => {
    expect(normalizeClassCodes([' b', 'a1'])).toEqual(['B', 'A1']);
    await rejects(
      async () => normalizeClassCodes(['B', 'b']),
      'DUPLICATE_VEHICLE_CLASS',
    );
    await rejects(
      async () => normalizeClassCodes([]),
      'VEHICLE_CLASS_REQUIRED',
    );
  });
});

describe('resolveRequestedClasses', () => {
  const served = new Map(ALLOWED.map((c) => [c.id, null]));

  it('returns ids in the version order', () => {
    expect(resolveRequestedClasses(['B', 'A1'], ALLOWED, served)).toEqual([
      'a1',
      'b',
    ]);
  });

  it('rejects classes the version does not allow', async () => {
    await rejects(
      async () => resolveRequestedClasses(['B', 'C'], ALLOWED, served),
      'VEHICLE_CLASS_NOT_ALLOWED_FOR_APPLICATION_TYPE',
    );
  });

  it('rejects classes the branch cannot serve', async () => {
    await rejects(
      async () =>
        resolveRequestedClasses(
          ['A', 'B'],
          ALLOWED,
          new Map([
            ['a', null],
            ['b', 'VEHICLE_CLASS_NOT_OFFERED' as const],
          ]),
        ),
      'VEHICLE_CLASS_NOT_OFFERED_BY_BRANCH',
    );
    await rejects(
      async () =>
        resolveRequestedClasses(
          ['B'],
          ALLOWED,
          new Map([['b', 'BRANCH_PROFILE_INCOMPLETE' as const]]),
        ),
      'BRANCH_PROFILE_INCOMPLETE',
    );
  });

  it('accepts classes without a blocker entry (already on the application)', () => {
    expect(resolveRequestedClasses(['B'], ALLOWED, new Map())).toEqual(['b']);
  });
});

describe('parseExistingLicence', () => {
  it('records what is known; everything may be unknown', () => {
    expect(parseExistingLicence({}, TODAY, DOB)).toEqual({
      licenceNumber: null,
      currentCardIssuedAt: null,
      expiresAt: null,
      classes: [],
    });
    expect(
      parseExistingLicence(
        {
          licenceNumber: ' B1234567 ',
          currentCardIssuedAt: '2024-01-15',
          expiresAt: '2032-01-14',
          classes: [
            { vehicleClassCode: 'b', firstObtainedAt: '2016-05-01' },
            { vehicleClassCode: 'A' },
          ],
        },
        TODAY,
        DOB,
      ),
    ).toEqual({
      licenceNumber: 'B1234567',
      currentCardIssuedAt: parseIsoDate('2024-01-15'),
      expiresAt: parseIsoDate('2032-01-14'),
      classes: [
        { vehicleClassCode: 'B', firstObtainedAt: parseIsoDate('2016-05-01') },
        { vehicleClassCode: 'A', firstObtainedAt: null },
      ],
    });
  });

  it.each([
    [{ currentCardIssuedAt: '2027-01-01' }, 'cannot be in the future'],
    [
      { currentCardIssuedAt: '2024-01-15', expiresAt: '2023-01-01' },
      'expire before it was issued',
    ],
    [
      { classes: [{ vehicleClassCode: 'B', firstObtainedAt: '2027-02-01' }] },
      'cannot be in the future',
    ],
    [
      { classes: [{ vehicleClassCode: 'B', firstObtainedAt: '1990-01-01' }] },
      'before the applicant',
    ],
    [
      { classes: [{ vehicleClassCode: 'B' }, { vehicleClassCode: 'b' }] },
      'listed once',
    ],
    [{ expiresAt: '2026-02-30' }, 'Invalid date'],
  ])('rejects %j', async (input, message) => {
    await rejects(
      async () => parseExistingLicence(input, TODAY, DOB),
      'INVALID_EXISTING_LICENCE',
    );
    expect(() => parseExistingLicence(input, TODAY, DOB)).toThrow(message);
  });
});

describe('normalizeDmtBarcode', () => {
  it('keeps digits as text and ignores spaces', () => {
    expect(normalizeDmtBarcode('16616916')).toBe('16616916');
    expect(normalizeDmtBarcode(' 1661 6916 ')).toBe('16616916');
    expect(normalizeDmtBarcode('00616916')).toBe('00616916');
  });

  it.each(['', '12345', '1'.repeat(21), '1661A916', '1661-6916'])(
    'rejects %j',
    async (raw) => {
      await rejects(() => normalizeDmtBarcode(raw), 'INVALID_DMT_BARCODE');
    },
  );
});

describe('assertDmtLodgement', () => {
  it('needs a lodged date for a barcode', async () => {
    expect(() => assertDmtLodgement(TODAY, '16616916')).not.toThrow();
    expect(() => assertDmtLodgement(null, null)).not.toThrow();
    expect(() => assertDmtLodgement(TODAY, null)).not.toThrow();
    await rejects(
      () => assertDmtLodgement(null, '16616916'),
      'DMT_BARCODE_REQUIRES_DATE',
    );
  });
});

describe('withColorLabel', () => {
  it('adds or removes one colour, keeping the canonical order', () => {
    expect(withColorLabel([], 'YELLOW', true)).toEqual(['YELLOW']);
    expect(withColorLabel(['YELLOW'], 'RED', true)).toEqual(['RED', 'YELLOW']);
    expect(withColorLabel(['RED', 'BLUE'], 'RED', false)).toEqual(['BLUE']);
    expect(withColorLabel(['BLUE'], 'BLUE', false)).toEqual([]);
  });

  it('is idempotent', () => {
    expect(withColorLabel(['RED'], 'RED', true)).toEqual(['RED']);
    expect(withColorLabel(['RED'], 'BLUE', false)).toEqual(['RED']);
  });

  it('normalises an unordered or duplicated input', () => {
    expect(withColorLabel(['YELLOW', 'RED', 'RED'], 'GREEN', true)).toEqual([
      'RED',
      'GREEN',
      'YELLOW',
    ]);
  });
});

describe('parseLabelFilter', () => {
  it('splits, trims, upper-cases and dedupes', () => {
    expect(parseLabelFilter('red, BLUE,red')).toEqual(['RED', 'BLUE']);
    expect(parseLabelFilter(['RED', 'green,blue'])).toEqual([
      'RED',
      'GREEN',
      'BLUE',
    ]);
  });

  it('treats an empty value as no filter', () => {
    expect(parseLabelFilter('')).toBeUndefined();
    expect(parseLabelFilter(' , ')).toBeUndefined();
    expect(parseLabelFilter(undefined)).toBeUndefined();
  });

  it('keeps unknown values for validation to refuse', () => {
    expect(parseLabelFilter('RED,orange')).toEqual(['RED', 'ORANGE']);
  });
});
