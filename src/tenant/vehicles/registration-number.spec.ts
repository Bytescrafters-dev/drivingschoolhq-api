import { expectAppError } from '../../../test/support/fakes.js';
import {
  normalizeRegistrationNumber,
  parseRegistrationNumber,
} from './registration-number.js';

describe('normalizeRegistrationNumber', () => {
  it.each([
    ['SRI-232', 'SRI-232'],
    ['GM-1234', 'GM-1234'],
    ['YL-4567', 'YL-4567'],
    ['CAA-3250', 'CAA-3250'],
    ['65-1234', '65-1234'],
    ['250-1234', '250-1234'],
  ])('accepts %s', (input, expected) => {
    expect(normalizeRegistrationNumber(input)).toBe(expected);
  });

  it.each(['CAA-1234', 'CAA 1234', 'caa-1234', ' caa1234 ', 'CAA - 1234'])(
    'treats %j as CAA-1234',
    (input) => {
      expect(normalizeRegistrationNumber(input)).toBe('CAA-1234');
    },
  );

  it('accepts a space between a digit series and its number', () => {
    expect(normalizeRegistrationNumber('65 1234')).toBe('65-1234');
  });

  it('requires a separator after a digit series (651234 is ambiguous)', () => {
    expect(normalizeRegistrationNumber('651234')).toBeNull();
    expect(normalizeRegistrationNumber('65-1234')).not.toBe(
      normalizeRegistrationNumber('651-234'),
    );
  });

  it.each([
    '',
    'CAA',
    '1234',
    'CAAA-1234',
    'CAA-12345',
    '2500-1234',
    'WP CAA-1234',
    'CA1-234',
    'CAA/1234',
  ])('rejects %j', (input) => {
    expect(normalizeRegistrationNumber(input)).toBeNull();
  });

  it('throws INVALID_REGISTRATION_NUMBER from the parser', async () => {
    await expectAppError(
      Promise.resolve().then(() => parseRegistrationNumber('WP CAA-1234')),
      'INVALID_REGISTRATION_NUMBER',
    );
  });
});
