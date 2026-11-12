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
  it('blocks a vehicle that is on loan elsewhere or rented out', () => {
    const base = {
      status: VehicleStatus.ACTIVE,
      classOffered: true,
      revenueLicenceExpiresOn: null,
      insuranceExpiresOn: null,
    };
    const today = new Date('2026-11-13T00:00:00.000Z');
    expect(
      evaluateVehicleReadiness({ ...base, elsewhere: 'ON_LOAN' }, today),
    ).toMatchObject({ usable: false, blockers: [{ code: 'VEHICLE_ON_LOAN' }] });
    expect(
      evaluateVehicleReadiness({ ...base, elsewhere: 'RENTED_OUT' }, today),
    ).toMatchObject({
      usable: false,
      blockers: [{ code: 'VEHICLE_RENTED_OUT' }],
    });
    expect(
      evaluateVehicleReadiness({ ...base, elsewhere: null }, today).usable,
    ).toBe(true);
  });
  it('treats outside vehicles: no missing-document warnings, blocked between rentals', () => {
    const today = new Date('2026-11-13T00:00:00.000Z');
    const external = {
      status: VehicleStatus.ACTIVE,
      classOffered: true,
      revenueLicenceExpiresOn: null,
      insuranceExpiresOn: parseIsoDate('2026-11-01'),
      external: true,
    };
    const rented = evaluateVehicleReadiness(external, today);
    expect(rented.usable).toBe(true);
    // Entered dates still warn; missing ones don't.
    expect(rented.warnings.map((w) => w.code)).toEqual(['INSURANCE_EXPIRED']);
    expect(
      evaluateVehicleReadiness(
        { ...external, elsewhere: 'NOT_ON_RENTAL' },
        today,
      ),
    ).toMatchObject({
      usable: false,
      blockers: [{ code: 'VEHICLE_NOT_ON_RENTAL' }],
    });
  });
});
