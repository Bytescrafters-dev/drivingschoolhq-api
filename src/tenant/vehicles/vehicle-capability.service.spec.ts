import {
  BranchStatus,
  DrivingSchoolGrade,
  VehicleOwnershipType,
  VehicleStatus,
} from '../../generated/prisma/enums.js';
import {
  InMemoryBranchProfileRepository,
  InMemoryVehicleClassRepository,
} from '../../../test/support/branch-profile-fakes.js';
import { FixedClock, expectAppError } from '../../../test/support/fakes.js';
import { parseIsoDate } from '../../common/time/calendar-date.js';
import { VehicleClassCatalogService } from '../../reference-data/vehicle-classes/vehicle-class-catalog.service.js';
import { BranchCapabilityService } from '../branches/profile/branch-capability.service.js';
import type {
  Vehicle,
  VehicleRepository,
} from './interfaces/vehicle.repository.js';
import { VehicleCapabilityService } from './vehicle-capability.service.js';

async function setup() {
  const classes = new InMemoryVehicleClassRepository();
  const catalog = new VehicleClassCatalogService(classes);
  const branchProfiles = new InMemoryBranchProfileRepository();
  const vehicles = new Map<string, Vehicle>();
  const repo = {
    findById: async (tenantId: string, id: string) => {
      const v = vehicles.get(id);
      return v?.tenantId === tenantId ? v : null;
    },
  } as unknown as VehicleRepository;
  const service = new VehicleCapabilityService(
    repo,
    new BranchCapabilityService(branchProfiles, catalog),
    catalog,
    new FixedClock(new Date('2026-11-11T04:00:00.000Z')),
  );
  const tenantId = crypto.randomUUID();
  const branchId = crypto.randomUUID();
  const otherBranchId = crypto.randomUUID();
  for (const id of [branchId, otherBranchId]) {
    await branchProfiles.recordLicence({
      tenantId,
      branchId: id,
      licenceNumber: 'DS/1',
      grade: DrivingSchoolGrade.C,
      issuedOn: parseIsoDate('2026-01-01'),
      expiresOn: parseIsoDate('2027-01-01'),
      recordedByTenantUserId: crypto.randomUUID(),
    });
    await branchProfiles.replaceOfferedClasses(tenantId, id, [
      classes.idOf('B'),
      classes.idOf('A'),
    ]);
  }

  function vehicle(overrides: Partial<Vehicle> = {}): string {
    const id = crypto.randomUUID();
    vehicles.set(id, {
      id,
      tenantId,
      ownershipType: VehicleOwnershipType.TENANT_OWNED,
      homeBranchId: branchId,
      homeBranch: { id: branchId, name: 'Main', status: BranchStatus.ACTIVE },
      vehicleClassId: classes.idOf('B'),
      registrationNumber: 'CAA-3250',
      make: 'Toyota',
      model: 'Vitz',
      year: 2018,
      transmission: null,
      hasDualControls: true,
      status: VehicleStatus.ACTIVE,
      retiredAt: null,
      currentOdometerKm: null,
      revenueLicenceNumber: null,
      revenueLicenceExpiresOn: null,
      insuranceProvider: null,
      insurancePolicyNumber: null,
      insuranceExpiresOn: null,
      createdByTenantUserId: crypto.randomUUID(),
      createdAt: new Date(),
      updatedAt: new Date(),
      ...overrides,
    });
    return id;
  }

  return { service, tenantId, branchId, otherBranchId, vehicle };
}

describe('VehicleCapabilityService.assertUsableAt', () => {
  it('accepts an active home-branch vehicle of an offered class, even without documents', async () => {
    const s = await setup();
    await expect(
      s.service.assertUsableAt(s.tenantId, s.vehicle(), s.branchId, 'B'),
    ).resolves.toBeUndefined();
  });

  it('checks the branch first', async () => {
    const s = await setup();
    await expectAppError(
      s.service.assertUsableAt(s.tenantId, s.vehicle(), s.branchId, 'CE'),
      'VEHICLE_CLASS_NOT_OFFERED',
    );
  });

  it('rejects a vehicle of another class', async () => {
    const s = await setup();
    await expectAppError(
      s.service.assertUsableAt(s.tenantId, s.vehicle(), s.branchId, 'A'),
      'VEHICLE_CLASS_MISMATCH',
    );
  });

  it('rejects use at a branch other than the home branch', async () => {
    const s = await setup();
    await expectAppError(
      s.service.assertUsableAt(s.tenantId, s.vehicle(), s.otherBranchId, 'B'),
      'VEHICLE_NOT_IN_BRANCH',
    );
  });

  it.each([
    VehicleStatus.MAINTENANCE,
    VehicleStatus.UNAVAILABLE,
    VehicleStatus.RETIRED,
  ])('rejects a %s vehicle', async (status) => {
    const s = await setup();
    await expectAppError(
      s.service.assertUsableAt(
        s.tenantId,
        s.vehicle({ status }),
        s.branchId,
        'B',
      ),
      'VEHICLE_NOT_USABLE',
    );
  });

  it("does not find another tenant's vehicle", async () => {
    const s = await setup();
    const other = await setup();
    await expectAppError(
      other.service.assertUsableAt(
        other.tenantId,
        s.vehicle(),
        other.branchId,
        'B',
      ),
      'VEHICLE_NOT_FOUND',
    );
  });
});
