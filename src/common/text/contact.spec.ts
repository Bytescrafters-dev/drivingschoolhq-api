import { normalizePassport } from './passport.js';
import { normalizeContactPhone } from './phone.js';

describe('normalizePassport', () => {
  it.each([
    [' n1234567 ', 'N1234567'],
    ['N 123-4567', 'N1234567'],
    ['ab12345', 'AB12345'],
  ])('normalises %s', (input, expected) => {
    expect(normalizePassport(input)).toBe(expected);
  });

  it.each(['', 'N12', 'N1234/567', 'X'.repeat(21)])('rejects %s', (input) => {
    expect(normalizePassport(input)).toBeNull();
  });
});

describe('normalizeContactPhone', () => {
  it.each([
    ['0771234567', '+94771234567'],
    ['+94 77 123 4567', '+94771234567'],
    ['+1 (202) 555-0100', '+12025550100'],
    ['0044 20 7946 0958', '+442079460958'],
  ])('normalises %s', (input, expected) => {
    expect(normalizeContactPhone(input)).toBe(expected);
  });

  it.each(['', '12345', '2025550100', '+940771234567', '+0123456789'])(
    'rejects %s',
    (input) => {
      expect(normalizeContactPhone(input)).toBeNull();
    },
  );
});
