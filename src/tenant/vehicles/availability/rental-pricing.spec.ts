import { expectAppError } from '../../../../test/support/fakes.js';
import { RentalRateType } from '../../../generated/prisma/enums.js';
import {
  chargeUnits,
  displayCharge,
  parseRate,
  rentalCharge,
  returnCharge,
} from './rental-pricing.js';

const at = (iso: string) => new Date(iso);
const period = (from: string, to: string) => ({
  startsAt: at(from),
  endsAt: at(to),
});

describe('rental pricing', () => {
  describe('parseRate', () => {
    it('stores FREE as zero and rejects an amount for it', async () => {
      expect(parseRate(RentalRateType.FREE, undefined)).toBe('0.00');
      expect(parseRate(RentalRateType.FREE, '0')).toBe('0.00');
      await expectAppError(
        Promise.resolve().then(() => parseRate(RentalRateType.FREE, '100')),
        'INVALID_RATE',
      );
    });

    it('requires an amount for paid rates and normalises it', async () => {
      expect(parseRate(RentalRateType.PER_DAY, '12000')).toBe('12000.00');
      await expectAppError(
        Promise.resolve().then(() => parseRate(RentalRateType.FLAT, null)),
        'RATE_AMOUNT_REQUIRED',
      );
    });
  });

  describe('chargeUnits', () => {
    const threeDays = period('2026-11-13T08:00:00Z', '2026-11-16T08:00:00Z');

    it('counts started days and hours, at least one', () => {
      expect(chargeUnits(RentalRateType.PER_DAY, threeDays, null)).toBe(3);
      expect(
        chargeUnits(
          RentalRateType.PER_DAY,
          period('2026-11-13T08:00:00Z', '2026-11-16T08:01:00Z'),
          null,
        ),
      ).toBe(4);
      expect(
        chargeUnits(
          RentalRateType.PER_HOUR,
          period('2026-11-13T08:00:00Z', '2026-11-13T10:30:00Z'),
          null,
        ),
      ).toBe(3);
      expect(
        chargeUnits(
          RentalRateType.PER_HOUR,
          period('2026-11-13T08:00:00Z', '2026-11-13T08:00:00Z'),
          null,
        ),
      ).toBe(1);
    });

    it('charges FLAT once, FREE never, PER_KM by distance', () => {
      expect(chargeUnits(RentalRateType.FLAT, threeDays, null)).toBe(1);
      expect(chargeUnits(RentalRateType.FREE, threeDays, 500)).toBe(0);
      expect(chargeUnits(RentalRateType.PER_KM, threeDays, 620)).toBe(620);
      expect(chargeUnits(RentalRateType.PER_KM, threeDays, null)).toBeNull();
    });
  });

  describe('rentalCharge', () => {
    it('multiplies exactly in cents', () => {
      const days = period('2026-11-13T08:00:00Z', '2026-11-16T08:00:00Z');
      expect(rentalCharge(RentalRateType.PER_DAY, '12000.00', days, null)).toBe(
        '36000.00',
      );
      expect(rentalCharge(RentalRateType.PER_KM, '0.10', days, 3)).toBe('0.30');
      expect(rentalCharge(RentalRateType.PER_KM, '45.50', days, 620)).toBe(
        '28210.00',
      );
      expect(
        rentalCharge(RentalRateType.PER_KM, '45.50', days, null),
      ).toBeNull();
      expect(rentalCharge(RentalRateType.FREE, '0.00', days, 10)).toBe('0.00');
    });

    it('rejects amounts that do not fit NUMERIC(12,2)', async () => {
      await expectAppError(
        Promise.resolve().then(() =>
          rentalCharge(
            RentalRateType.PER_KM,
            '9999999999.00',
            period('2026-11-13T08:00:00Z', '2026-11-14T08:00:00Z'),
            2,
          ),
        ),
        'RENTAL_AMOUNT_TOO_LARGE',
      );
    });
  });

  describe('returnCharge', () => {
    const rental = (returnOdometerKm: number) => ({
      rateType: RentalRateType.PER_KM,
      rateAmount: '45.50',
      handedOverAt: at('2026-11-13T08:00:00Z'),
      returnedAt: at('2026-11-14T08:00:00Z'),
      handoverOdometerKm: 1_000,
      returnOdometerKm,
    });

    it('uses the computed charge unless staff override it', () => {
      expect(returnCharge(rental(1_620), null)).toEqual({
        computed: '28210.00',
        finalAmount: '28210.00',
      });
      expect(returnCharge(rental(1_620), '25000.00')).toEqual({
        computed: '28210.00',
        finalAmount: '25000.00',
      });
    });

    it('lets an override rescue a charge too large to store (mistyped km)', async () => {
      // 9,999,000 km × 9,999.00 doesn't fit NUMERIC(12,2).
      const typo = { ...rental(9_999_999), rateAmount: '9999.00' };
      await expectAppError(
        Promise.resolve().then(() => returnCharge(typo, null)),
        'RENTAL_AMOUNT_TOO_LARGE',
      );
      expect(returnCharge(typo, '30000.00')).toEqual({
        computed: null,
        finalAmount: '30000.00',
      });
      expect(displayCharge(typo)).toBeNull();
    });
  });
});
