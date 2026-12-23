import { VehicleBookingStatus } from '../../../generated/prisma/enums.js';
import {
  bookingFlags,
  type BookingKind,
  currentHolder,
  findConflict,
  heldThroughout,
  holdingBranchId,
  nextScheduled,
  occupiedPeriod,
  type OpenBooking,
  overlaps,
} from './booking-period.js';

const at = (iso: string) => new Date(iso);
const NOW = at('2026-11-13T12:00:00Z');

function booking(overrides: Partial<OpenBooking> = {}): OpenBooking {
  return {
    id: crypto.randomUUID(),
    kind: 'INTERNAL_LOAN' as BookingKind,
    branchId: 'branch-b',
    status: VehicleBookingStatus.SCHEDULED,
    startsAt: at('2026-11-14T08:00:00Z'),
    endsAt: at('2026-11-16T08:00:00Z'),
    handedOverAt: null,
    ...overrides,
  };
}

describe('booking periods', () => {
  it('treats periods as half-open: back-to-back bookings do not clash', () => {
    const a = {
      startsAt: at('2026-11-14T08:00:00Z'),
      endsAt: at('2026-11-15T08:00:00Z'),
    };
    const b = {
      startsAt: at('2026-11-15T08:00:00Z'),
      endsAt: at('2026-11-16T08:00:00Z'),
    };
    expect(overlaps(a, b)).toBe(false);
    expect(overlaps(a, { ...b, startsAt: at('2026-11-15T07:59:00Z') })).toBe(
      true,
    );
  });

  it('extends an overdue ACTIVE booking until now and starts it at an early handover', () => {
    const active = booking({
      status: VehicleBookingStatus.ACTIVE,
      startsAt: at('2026-11-10T08:00:00Z'),
      endsAt: at('2026-11-12T08:00:00Z'),
      handedOverAt: at('2026-11-09T18:00:00Z'),
    });
    expect(occupiedPeriod(active, NOW)).toEqual({
      startsAt: at('2026-11-09T18:00:00Z'),
      endsAt: NOW,
    });
    // SCHEDULED bookings occupy exactly their plan.
    const planned = booking();
    expect(occupiedPeriod(planned, NOW)).toEqual({
      startsAt: planned.startsAt,
      endsAt: planned.endsAt,
    });
  });

  it('finds clashes with open bookings only, excluding the booking itself', () => {
    const scheduled = booking();
    const cancelled = booking({
      status: VehicleBookingStatus.CANCELLED,
      startsAt: at('2026-11-20T08:00:00Z'),
      endsAt: at('2026-11-21T08:00:00Z'),
    });
    const wanted = {
      startsAt: at('2026-11-15T08:00:00Z'),
      endsAt: at('2026-11-17T08:00:00Z'),
    };
    expect(findConflict(wanted, [scheduled, cancelled], NOW)).toBe(scheduled);
    expect(findConflict(wanted, [scheduled], NOW, scheduled.id)).toBeNull();
    expect(
      findConflict(
        {
          startsAt: at('2026-11-20T08:00:00Z'),
          endsAt: at('2026-11-21T08:00:00Z'),
        },
        [scheduled, cancelled],
        NOW,
      ),
    ).toBeNull();
  });

  it('a new booking cannot start while an overdue one is still out', () => {
    const overdue = booking({
      status: VehicleBookingStatus.ACTIVE,
      startsAt: at('2026-11-10T08:00:00Z'),
      endsAt: at('2026-11-12T08:00:00Z'),
      handedOverAt: at('2026-11-10T08:00:00Z'),
    });
    expect(
      findConflict(
        {
          startsAt: at('2026-11-13T10:00:00Z'),
          endsAt: at('2026-11-14T10:00:00Z'),
        },
        [overdue],
        NOW,
      ),
    ).toBe(overdue);
  });

  it('flags overdue and late handovers', () => {
    expect(
      bookingFlags(
        booking({
          status: VehicleBookingStatus.ACTIVE,
          endsAt: at('2026-11-13T11:00:00Z'),
          handedOverAt: at('2026-11-12T08:00:00Z'),
        }),
        NOW,
      ),
    ).toEqual({ overdue: true, handoverLate: false });
    expect(
      bookingFlags(booking({ startsAt: at('2026-11-13T11:00:00Z') }), NOW),
    ).toEqual({ overdue: false, handoverLate: true });
    expect(bookingFlags(booking(), NOW)).toEqual({
      overdue: false,
      handoverLate: false,
    });
  });
});

describe('who holds the vehicle', () => {
  it('is the home branch unless a booking is ACTIVE', () => {
    const holder = currentHolder([booking()]);
    expect(holder).toEqual({ kind: 'HOME' });
    expect(holdingBranchId('home', holder)).toBe('home');
  });

  it('is the borrowing branch during an active loan', () => {
    const loan = booking({
      status: VehicleBookingStatus.ACTIVE,
      handedOverAt: NOW,
    });
    const holder = currentHolder([loan]);
    expect(holder).toEqual({
      kind: 'BRANCH',
      branchId: 'branch-b',
      booking: loan,
    });
    expect(holdingBranchId('home', holder)).toBe('branch-b');
  });

  it('is nobody during an active rental-out', () => {
    const rental = booking({
      kind: 'RENTAL_OUT',
      branchId: null,
      status: VehicleBookingStatus.ACTIVE,
      handedOverAt: NOW,
    });
    const holder = currentHolder([rental]);
    expect(holder.kind).toBe('RENTED_OUT');
    expect(holdingBranchId('home', holder)).toBeNull();
  });

  it('reports the earliest scheduled booking as next', () => {
    const later = booking({
      startsAt: at('2026-11-20T08:00:00Z'),
      endsAt: at('2026-11-21T08:00:00Z'),
    });
    const sooner = booking();
    expect(nextScheduled([later, sooner])).toBe(sooner);
    expect(nextScheduled([])).toBeNull();
  });
});

describe('heldThroughout', () => {
  const day = {
    startsAt: at('2026-11-14T08:00:00Z'),
    endsAt: at('2026-11-14T18:00:00Z'),
  };
  const held = (branchId: string, open: OpenBooking[]) =>
    heldThroughout('home', open, branchId, day, NOW);

  it('home branch: only while nothing takes the vehicle away', () => {
    expect(held('home', [])).toBe(true);
    expect(
      held('home', [booking({ startsAt: at('2026-11-14T17:00:00Z') })]),
    ).toBe(false);
    expect(held('home', [booking({ startsAt: day.endsAt })])).toBe(true);
  });

  it('another branch: only when loans to it cover the period without a gap', () => {
    expect(held('branch-b', [])).toBe(false);
    expect(held('branch-b', [booking()])).toBe(true);
    const morning = booking({ endsAt: at('2026-11-14T12:00:00Z') });
    const afternoon = (from: string, branchId = 'branch-b') =>
      booking({ startsAt: at(`2026-11-14T${from}:00Z`), branchId });
    expect(held('branch-b', [afternoon('12:00'), morning])).toBe(true);
    expect(held('branch-b', [morning, afternoon('13:00')])).toBe(false);
    expect(held('branch-b', [morning, afternoon('12:00', 'branch-c')])).toBe(
      false,
    );
  });
});
