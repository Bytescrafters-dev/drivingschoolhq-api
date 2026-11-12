import { parseIsoDate } from '../../../common/time/calendar-date.js';
import { MaintenanceType } from '../../../generated/prisma/enums.js';
import {
  maintenanceOdometerDecision,
  serviceStatus,
  serviceWarnings,
} from './service-plan.js';

const TODAY = parseIsoDate('2026-11-12');

function plan(
  nextServiceDate: string | null,
  nextServiceOdometerKm: number | null,
) {
  return {
    performedAt: new Date('2026-06-01T05:00:00.000Z'),
    maintenanceType: MaintenanceType.ROUTINE_SERVICE,
    nextServiceDate: nextServiceDate ? parseIsoDate(nextServiceDate) : null,
    nextServiceOdometerKm,
  };
}

const warningsFor = (
  next: string | null,
  km: number | null,
  current: number | null,
) => serviceWarnings(serviceStatus(plan(next, km), current, TODAY));

describe('serviceStatus', () => {
  it('is null without a plan', () => {
    expect(serviceStatus(null, 1000, TODAY)).toBeNull();
    expect(serviceStatus(plan(null, null), 1000, TODAY)).toBeNull();
  });

  it('counts days and km until the next service', () => {
    expect(
      serviceStatus(plan('2026-12-12', 55_000), 54_700, TODAY),
    ).toMatchObject({
      lastServiceType: 'ROUTINE_SERVICE',
      daysUntilService: 30,
      kmUntilService: 300,
    });
  });

  it('cannot count km without a current odometer', () => {
    expect(
      serviceStatus(plan(null, 55_000), null, TODAY)?.kmUntilService,
    ).toBeNull();
  });
});

describe('serviceWarnings', () => {
  it('is quiet when the service is far away', () => {
    expect(warningsFor('2027-03-01', 60_000, 50_000)).toEqual([]);
  });

  it('warns 500 km before the due km', () => {
    expect(warningsFor(null, 55_000, 54_500)).toEqual([
      {
        code: 'SERVICE_DUE_SOON',
        dueOn: null,
        dueAtKm: 55_000,
        daysLeft: null,
        kmLeft: 500,
      },
    ]);
    expect(warningsFor(null, 55_000, 54_499)).toEqual([]);
  });

  it('warns 14 days before the due date; the due day is still "soon"', () => {
    expect(warningsFor('2026-11-26', null, null)).toMatchObject([
      { code: 'SERVICE_DUE_SOON', daysLeft: 14 },
    ]);
    expect(warningsFor('2026-11-27', null, null)).toEqual([]);
    expect(warningsFor('2026-11-12', null, null)).toMatchObject([
      { code: 'SERVICE_DUE_SOON', daysLeft: 0 },
    ]);
  });

  it('is overdue once the date has passed or the km is reached', () => {
    expect(warningsFor('2026-11-10', null, null)).toEqual([
      {
        code: 'SERVICE_OVERDUE',
        dueOn: '2026-11-10',
        dueAtKm: null,
        daysOverdue: 2,
        kmOverdue: null,
      },
    ]);
    expect(warningsFor('2027-03-01', 55_000, 55_000)).toMatchObject([
      { code: 'SERVICE_OVERDUE', kmOverdue: 0, daysOverdue: null },
    ]);
    expect(warningsFor('2026-11-01', 55_000, 55_250)).toMatchObject([
      { code: 'SERVICE_OVERDUE', daysOverdue: 11, kmOverdue: 250 },
    ]);
  });

  it('prefers overdue over due soon', () => {
    expect(warningsFor('2026-11-01', 55_000, 54_900)).toMatchObject([
      { code: 'SERVICE_OVERDUE', daysOverdue: 11, kmOverdue: null },
    ]);
  });
});

describe('maintenanceOdometerDecision', () => {
  const latestReadingAt = new Date('2026-11-10T00:00:00.000Z');
  const decide = (odometerKm: number | null, performedAt: string) =>
    maintenanceOdometerDecision({
      odometerKm,
      performedAt: new Date(performedAt),
      currentOdometerKm: 54_000,
      latestReadingAt,
    });

  it('records the km when it is the latest reading', () => {
    expect(decide(54_200, '2026-11-12T05:00:00.000Z')).toBe('RECORD');
    expect(decide(54_000, '2026-11-12T05:00:00.000Z')).toBe('RECORD');
  });

  it('rejects a latest reading below the current odometer', () => {
    expect(decide(53_900, '2026-11-12T05:00:00.000Z')).toBe('DECREASE');
  });

  it('keeps backdated km on the record only', () => {
    expect(decide(53_000, '2026-11-01T05:00:00.000Z')).toBe('KEEP_ON_RECORD');
  });

  it('does nothing without a km', () => {
    expect(decide(null, '2026-11-12T05:00:00.000Z')).toBe('NONE');
  });

  it('records the first reading of a vehicle', () => {
    expect(
      maintenanceOdometerDecision({
        odometerKm: 10,
        performedAt: new Date('2026-01-01T00:00:00.000Z'),
        currentOdometerKm: null,
        latestReadingAt: null,
      }),
    ).toBe('RECORD');
  });
});
