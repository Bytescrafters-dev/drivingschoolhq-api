import { parseIsoDate } from '../../common/time/calendar-date.js';
import { VehicleStatus } from '../../generated/prisma/enums.js';
import { evaluateVehicleReadiness } from './vehicle-readiness.js';

const TODAY = parseIsoDate('2026-11-11');
const VALID = parseIsoDate('2027-06-30');

function input(
  overrides: Partial<Parameters<typeof evaluateVehicleReadiness>[0]> = {},
) {
  return {
    status: VehicleStatus.ACTIVE,
    classOffered: true,
    revenueLicenceExpiresOn: VALID,
    insuranceExpiresOn: VALID,
    ...overrides,
  };
}

describe('evaluateVehicleReadiness', () => {
  it('is usable when active, offered and documents are valid', () => {
    expect(evaluateVehicleReadiness(input(), TODAY)).toEqual({
      usable: true,
      blockers: [],
      warnings: [],
    });
  });

  it.each([
    [VehicleStatus.RETIRED, 'VEHICLE_RETIRED'],
    [VehicleStatus.MAINTENANCE, 'VEHICLE_IN_MAINTENANCE'],
    [VehicleStatus.UNAVAILABLE, 'VEHICLE_UNAVAILABLE'],
  ])('blocks a %s vehicle', (status, code) => {
    const readiness = evaluateVehicleReadiness(input({ status }), TODAY);
    expect(readiness.usable).toBe(false);
    expect(readiness.blockers).toEqual([{ code }]);
  });

  it('blocks when the branch no longer offers the class', () => {
    expect(
      evaluateVehicleReadiness(input({ classOffered: false }), TODAY).blockers,
    ).toEqual([{ code: 'VEHICLE_CLASS_NOT_OFFERED' }]);
  });

  it('only warns about missing, expired or expiring documents', () => {
    const readiness = evaluateVehicleReadiness(
      input({
        revenueLicenceExpiresOn: parseIsoDate('2026-11-10'),
        insuranceExpiresOn: null,
      }),
      TODAY,
    );
    expect(readiness).toEqual({
      usable: true,
      blockers: [],
      warnings: [
        { code: 'REVENUE_LICENCE_EXPIRED', expiredOn: '2026-11-10' },
        { code: 'INSURANCE_NOT_RECORDED' },
      ],
    });
    expect(
      evaluateVehicleReadiness(
        input({ insuranceExpiresOn: parseIsoDate('2026-11-11') }),
        TODAY,
      ).warnings,
    ).toEqual([
      { code: 'INSURANCE_EXPIRING', expiresOn: '2026-11-11', daysLeft: 0 },
    ]);
  });

  it('passes service warnings through without blocking', () => {
    const readiness = evaluateVehicleReadiness(
      input({
        service: {
          lastServiceAt: new Date('2026-06-01T00:00:00.000Z'),
          lastServiceType: 'ROUTINE_SERVICE',
          nextServiceDate: null,
          nextServiceOdometerKm: 55_000,
          daysUntilService: null,
          kmUntilService: 300,
        },
      }),
      TODAY,
    );
    expect(readiness).toEqual({
      usable: true,
      blockers: [],
      warnings: [
        {
          code: 'SERVICE_DUE_SOON',
          dueOn: null,
          dueAtKm: 55_000,
          daysLeft: null,
          kmLeft: 300,
        },
      ],
    });
  });

  it('does not nag about documents of a retired vehicle', () => {
    expect(
      evaluateVehicleReadiness(
        input({
          status: VehicleStatus.RETIRED,
          revenueLicenceExpiresOn: null,
          insuranceExpiresOn: null,
        }),
        TODAY,
      ).warnings,
    ).toEqual([]);
  });
});
