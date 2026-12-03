import {
  normalizeNic,
  normalizeSriLankanPhone,
  parseNic,
} from './sri-lanka.js';

describe('normalizeSriLankanPhone', () => {
  it.each([
    ['0771234567', '+94771234567'],
    ['771234567', '+94771234567'],
    ['94771234567', '+94771234567'],
    ['+94771234567', '+94771234567'],
    [' 077-123 4567 ', '+94771234567'],
    ['(011) 2345678', '+94112345678'],
  ])('normalises %s', (input, expected) => {
    expect(normalizeSriLankanPhone(input)).toBe(expected);
  });

  it.each([
    '',
    '12345',
    '+1 202 555 0100',
    '00771234567',
    '0071234567',
    '+940771234567',
  ])('rejects %s', (input) => {
    expect(normalizeSriLankanPhone(input)).toBeNull();
  });
});

describe('normalizeNic', () => {
  it.each([
    [' 901234567v ', '901234567V'],
    ['901234567X', '901234567X'],
    ['199012345678', '199012345678'],
  ])('normalises %s', (input, expected) => {
    expect(normalizeNic(input)).toBe(expected);
  });

  it.each(['12345', '901234567A', '1990123456789', '90123456V'])(
    'rejects %s',
    (input) => {
      expect(normalizeNic(input)).toBeNull();
    },
  );
});

describe('parseNic', () => {
  it('converts an old number to the same key as the new number', () => {
    expect(parseNic('912345678v')).toEqual({
      display: '912345678V',
      key: '199123405678',
      gender: 'MALE',
      birthDate: '1991-08-21',
    });
    expect(parseNic('199123405678')?.key).toBe('199123405678');
    expect(parseNic('912345678X')?.key).toBe('199123405678');
  });

  it('decodes women (day + 500)', () => {
    expect(parseNic('200075012345')).toMatchObject({
      gender: 'FEMALE',
      birthDate: '2000-09-06',
    });
  });

  it('counts February as 29 days in every year', () => {
    // 1991 is not a leap year, yet 1 March is day 61 and 31 December 366.
    expect(parseNic('910611234V')?.birthDate).toBe('1991-03-01');
    expect(parseNic('913661234V')?.birthDate).toBe('1991-12-31');
    expect(parseNic('910591234V')?.birthDate).toBe('1991-02-28');
    // Day 60 is 29 February: real in a leap year, no date otherwise.
    expect(parseNic('200006012345')?.birthDate).toBe('2000-02-29');
    expect(parseNic('910601234V')).toMatchObject({ birthDate: null });
  });

  it('ignores spaces and case', () => {
    expect(parseNic(' 1991 2340 5678 ')?.display).toBe('199123405678');
  });

  it.each([
    '',
    '91234567V',
    '9123456789',
    '910001234V',
    '913671234V',
    '915001234V',
    '918671234V',
    '189123405678',
    '19912340567A',
  ])('rejects %s', (input) => {
    expect(parseNic(input)).toBeNull();
  });
});
