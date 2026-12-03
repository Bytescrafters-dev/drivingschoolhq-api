import { expectAppError } from '../../test/support/fakes.js';
import {
  diffConditions,
  formatCustomerNumber,
  maskIdentifier,
  nicWarnings,
  normalizeConditions,
  resolveIdentity,
} from './customer-identity.js';
import { customerSearchTerms } from './customer-search.js';

const rejects = (fn: () => unknown, code: string) =>
  expectAppError(Promise.resolve().then(fn), code);

describe('resolveIdentity', () => {
  it('accepts NIC only, passport only, or both, normalized', () => {
    expect(resolveIdentity(null, { nicNumber: ' 912345678v ' })).toEqual({
      nicNumber: '912345678V',
      nicKey: '199123405678',
      passportNumber: null,
      passportCountry: null,
    });
    expect(
      resolveIdentity(null, {
        passportNumber: 'n 123-4567',
        passportCountry: 'GB',
      }),
    ).toMatchObject({ nicKey: null, passportNumber: 'N1234567' });
    expect(
      resolveIdentity(null, {
        nicNumber: '199123405678',
        passportNumber: 'N1234567',
        passportCountry: 'LK',
      }),
    ).toMatchObject({ nicKey: '199123405678', passportCountry: 'LK' });
  });

  it('requires an identity', async () => {
    await rejects(
      () => resolveIdentity(null, {}),
      'CUSTOMER_IDENTITY_REQUIRED',
    );
  });

  it('requires the passport country with a passport, and not without one', async () => {
    await rejects(
      () => resolveIdentity(null, { passportNumber: 'N1234567' }),
      'PASSPORT_COUNTRY_REQUIRED',
    );
    await rejects(
      () =>
        resolveIdentity(null, {
          nicNumber: '199123405678',
          passportCountry: 'GB',
        }),
      'INVALID_CUSTOMER_IDENTITY',
    );
  });

  it('rejects malformed values', async () => {
    await rejects(
      () => resolveIdentity(null, { nicNumber: '913671234V' }),
      'INVALID_CUSTOMER_IDENTITY',
    );
    await rejects(
      () =>
        resolveIdentity(null, { passportNumber: 'N1', passportCountry: 'GB' }),
      'INVALID_CUSTOMER_IDENTITY',
    );
  });

  it('returns identity fields only, even from a whole record', () => {
    const record = {
      id: 'c1',
      tenantId: 't1',
      lastName: 'Perera',
      ...resolveIdentity(null, { nicNumber: '199123405678' }),
    };
    expect(Object.keys(resolveIdentity(record, {})).sort()).toEqual([
      'nicKey',
      'nicNumber',
      'passportCountry',
      'passportNumber',
    ]);
  });

  it('applies changes and keeps at least one identity', async () => {
    const current = resolveIdentity(null, {
      nicNumber: '199123405678',
      passportNumber: 'N1234567',
      passportCountry: 'GB',
    });
    expect(resolveIdentity(current, { passportNumber: null })).toMatchObject({
      passportNumber: null,
      passportCountry: null,
      nicKey: '199123405678',
    });
    const nicOnly = resolveIdentity(current, { passportNumber: null });
    await rejects(
      () => resolveIdentity(nicOnly, { nicNumber: null }),
      'CUSTOMER_IDENTITY_REQUIRED',
    );
  });
});

describe('nicWarnings', () => {
  const dob = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

  it('is quiet when the NIC agrees', () => {
    expect(nicWarnings('912345678V', dob('1991-08-21'), 'MALE')).toEqual([]);
  });

  it('warns on a birth date or gender mismatch', () => {
    expect(
      nicWarnings('912345678V', dob('1991-08-22'), 'FEMALE').map((w) => w.code),
    ).toEqual(['NIC_DOB_MISMATCH', 'NIC_GENDER_MISMATCH']);
  });

  it('skips the date check for day 60 in a non-leap year, and without a NIC', () => {
    expect(nicWarnings('910601234V', dob('1991-03-01'), 'MALE')).toEqual([]);
    expect(nicWarnings(null, dob('1991-03-01'), 'MALE')).toEqual([]);
  });
});

describe('driving conditions', () => {
  it('normalizes notes and rejects a type twice', async () => {
    expect(
      normalizeConditions([
        { type: 'HEARING_IMPAIRMENT', note: '  ' },
        { type: 'OTHER', note: ' Uses a hand control ' },
      ]),
    ).toEqual([
      { type: 'HEARING_IMPAIRMENT', note: null },
      { type: 'OTHER', note: 'Uses a hand control' },
    ]);
    await rejects(
      () =>
        normalizeConditions([{ type: 'OTHER' }, { type: 'OTHER', note: 'x' }]),
      'DUPLICATE_DRIVING_CONDITION',
    );
  });

  it('diffs by type only', () => {
    expect(
      diffConditions(
        [
          { type: 'HEARING_IMPAIRMENT', note: null },
          { type: 'OTHER', note: 'a' },
        ],
        [
          { type: 'OTHER', note: 'b' },
          { type: 'MONOCULAR_VISION', note: null },
        ],
      ),
    ).toEqual({
      added: ['MONOCULAR_VISION'],
      removed: ['HEARING_IMPAIRMENT'],
      noteChanged: ['OTHER'],
    });
  });
});

describe('formatting helpers', () => {
  it('formats customer numbers and masks identifiers', () => {
    expect(formatCustomerNumber(1)).toBe('CUS-000001');
    expect(formatCustomerNumber(1234567)).toBe('CUS-1234567');
    expect(maskIdentifier('199123405678')).toBe('***5678');
    expect(maskIdentifier(null)).toBeNull();
  });
});

describe('customerSearchTerms', () => {
  it('normalizes identifiers and phones the way they are stored', () => {
    expect(customerSearchTerms('cus-0001 2')).toMatchObject({
      identifier: 'CUS00012',
      customerNumber: 'CUS-00012',
    });
    expect(customerSearchTerms('91234')?.oldNicKeyPrefix).toBe('1991234');
    expect(customerSearchTerms('9123456')?.oldNicKeyPrefix).toBe('1991234056');
    expect(customerSearchTerms('912345678v')?.oldNicKeyPrefix).toBe(
      '199123405678',
    );
    // Two characters only search names (and phones).
    expect(customerSearchTerms('19')).toMatchObject({
      identifier: null,
      customerNumber: null,
      oldNicKeyPrefix: null,
    });
    expect(customerSearchTerms('n12 3')).toMatchObject({
      identifier: 'N123',
      phonePrefix: null,
    });
    expect(customerSearchTerms('077 123')?.phonePrefix).toBe('+9477123');
    expect(customerSearchTerms('+4420')?.phonePrefix).toBe('+4420');
    expect(customerSearchTerms('200012')?.phonePrefix).toBe('+94200012');
    expect(customerSearchTerms('Perera')).toMatchObject({
      text: 'Perera',
      phonePrefix: null,
    });
  });

  it('ignores searches shorter than two characters', () => {
    expect(customerSearchTerms(' a ')).toBeNull();
  });
});
