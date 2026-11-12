import { DrivingSchoolGrade } from '../../../generated/prisma/enums.js';
import {
  InMemoryBranchProfileRepository,
  InMemoryVehicleClassRepository,
} from '../../../../test/support/branch-profile-fakes.js';
import { expectAppError } from '../../../../test/support/fakes.js';
import { parseIsoDate } from '../../../common/time/calendar-date.js';
import { VehicleClassCatalogService } from '../../../reference-data/vehicle-classes/vehicle-class-catalog.service.js';
import {
  BranchCapabilityService,
  servingBlocker,
} from './branch-capability.service.js';

async function setup() {
  const classes = new InMemoryVehicleClassRepository();
  const profiles = new InMemoryBranchProfileRepository();
  const service = new BranchCapabilityService(
    profiles,
    new VehicleClassCatalogService(classes),
  );
  const tenantId = crypto.randomUUID();
  const licensed = crypto.randomUUID();
  const unlicensed = crypto.randomUUID();
  await profiles.recordLicence({
    tenantId,
    branchId: licensed,
    licenceNumber: 'DS/1',
    grade: DrivingSchoolGrade.C,
    issuedOn: parseIsoDate('2026-01-01'),
    expiresOn: parseIsoDate('2027-01-01'),
    recordedByTenantUserId: crypto.randomUUID(),
  });
  await profiles.replaceOfferedClasses(tenantId, licensed, [classes.idOf('B')]);
  return { service, classes, tenantId, licensed, unlicensed };
}

describe('BranchCapabilityService', () => {
  it('needs a recorded licence and the class on offer', () => {
    expect(servingBlocker(null, 'b')).toBe('BRANCH_PROFILE_INCOMPLETE');
    const state = {
      currentLicence: {} as never,
      offeredVehicleClassIds: ['b'],
    };
    expect(servingBlocker(state, 'b')).toBeNull();
    expect(servingBlocker(state, 'a')).toBe('VEHICLE_CLASS_NOT_OFFERED');
  });

  it('evaluates many branches with the same rule as assertCanServe', async () => {
    const s = await setup();
    const blockers = await s.service.blockersFor(
      s.tenantId,
      [s.licensed, s.unlicensed],
      s.classes.idOf('B'),
    );
    expect(blockers.get(s.licensed)).toBeNull();
    expect(blockers.get(s.unlicensed)).toBe('BRANCH_PROFILE_INCOMPLETE');
    expect(
      (
        await s.service.blockersFor(
          s.tenantId,
          [s.licensed],
          s.classes.idOf('A'),
        )
      ).get(s.licensed),
    ).toBe('VEHICLE_CLASS_NOT_OFFERED');
    await expect(
      s.service.assertCanServe(s.tenantId, s.licensed, 'B'),
    ).resolves.toBeUndefined();
    await expectAppError(
      s.service.assertCanServe(s.tenantId, s.unlicensed, 'B'),
      'BRANCH_PROFILE_INCOMPLETE',
    );
    await expectAppError(
      s.service.assertCanServe(s.tenantId, s.licensed, 'A'),
      'VEHICLE_CLASS_NOT_OFFERED',
    );
  });
});
