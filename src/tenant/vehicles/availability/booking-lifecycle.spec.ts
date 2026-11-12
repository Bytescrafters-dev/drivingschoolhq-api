import { expectAppError } from '../../../../test/support/fakes.js';
import { VehicleBookingStatus } from '../../../generated/prisma/enums.js';
import {
  assertCanHandOver,
  assertCanReturn,
  assertCancellable,
  assertEditable,
  assertPlannedPeriod,
  eventTime,
} from './booking-lifecycle.js';
import type { BookingTimes } from './booking-period.js';

const at = (iso: string) => new Date(iso);
const NOW = at('2026-11-13T12:00:00Z');
const run = (fn: () => unknown) => Promise.resolve().then(fn);

function times(overrides: Partial<BookingTimes> = {}): BookingTimes {
  return {
    status: VehicleBookingStatus.SCHEDULED,
    startsAt: at('2026-11-14T08:00:00Z'),
    endsAt: at('2026-11-16T08:00:00Z'),
    handedOverAt: null,
    ...overrides,
  };
}
const active = () =>
  times({
    status: VehicleBookingStatus.ACTIVE,
    startsAt: at('2026-11-13T08:00:00Z'),
    handedOverAt: at('2026-11-13T09:00:00Z'),
  });

describe('booking lifecycle', () => {
  it('validates planned periods', async () => {
    await expectAppError(
      run(() =>
        assertPlannedPeriod(
          {
            startsAt: at('2026-11-15T08:00:00Z'),
            endsAt: at('2026-11-15T08:00:00Z'),
          },
          NOW,
        ),
      ),
      'INVALID_BOOKING_PERIOD',
    );
    await expectAppError(
      run(() =>
        assertPlannedPeriod(
          {
            startsAt: at('2026-11-10T08:00:00Z'),
            endsAt: at('2026-11-13T11:00:00Z'),
          },
          NOW,
        ),
      ),
      'BOOKING_IN_PAST',
    );
    // Starting in the past is fine (booked as it is being handed over).
    expect(() =>
      assertPlannedPeriod(
        {
          startsAt: at('2026-11-13T11:00:00Z'),
          endsAt: at('2026-11-14T11:00:00Z'),
        },
        NOW,
      ),
    ).not.toThrow();
  });

  it('rejects event times in the future', async () => {
    expect(eventTime(undefined, NOW)).toEqual(NOW);
    await expectAppError(
      run(() => eventTime('2026-11-13T13:00:00Z', NOW)),
      'BOOKING_TIME_IN_FUTURE',
    );
  });

  it('allows handover of SCHEDULED bookings before their end', async () => {
    expect(() => assertCanHandOver(times(), NOW)).not.toThrow();
    await expectAppError(
      run(() => assertCanHandOver(times(), at('2026-11-16T08:00:00Z'))),
      'BOOKING_PERIOD_ENDED',
    );
    await expectAppError(
      run(() => assertCanHandOver(active(), NOW)),
      'BOOKING_ALREADY_HANDED_OVER',
    );
    await expectAppError(
      run(() =>
        assertCanHandOver(
          times({ status: VehicleBookingStatus.CANCELLED }),
          NOW,
        ),
      ),
      'BOOKING_CLOSED',
    );
  });

  it('returns ACTIVE bookings, not before the handover', async () => {
    expect(() => assertCanReturn(active(), NOW)).not.toThrow();
    await expectAppError(
      run(() => assertCanReturn(active(), at('2026-11-13T08:30:00Z'))),
      'RETURN_BEFORE_HANDOVER',
    );
    await expectAppError(
      run(() => assertCanReturn(times(), NOW)),
      'BOOKING_NOT_HANDED_OVER',
    );
  });

  it('cancels SCHEDULED bookings only', async () => {
    expect(() => assertCancellable(times())).not.toThrow();
    await expectAppError(
      run(() => assertCancellable(active())),
      'BOOKING_ALREADY_HANDED_OVER',
    );
    await expectAppError(
      run(() =>
        assertCancellable(times({ status: VehicleBookingStatus.COMPLETED })),
      ),
      'BOOKING_CLOSED',
    );
  });

  it('fixes the start once handed over; closed bookings never change', async () => {
    expect(() =>
      assertEditable(active(), { startsAt: active().startsAt }),
    ).not.toThrow();
    await expectAppError(
      run(() =>
        assertEditable(active(), { startsAt: at('2026-11-12T08:00:00Z') }),
      ),
      'BOOKING_ALREADY_HANDED_OVER',
    );
    await expectAppError(
      run(() =>
        assertEditable(times({ status: VehicleBookingStatus.COMPLETED }), {}),
      ),
      'BOOKING_CLOSED',
    );
  });
});
