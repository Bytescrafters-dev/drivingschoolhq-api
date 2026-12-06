import { Inject, Injectable } from '@nestjs/common';
import { AppError } from '../../../common/errors/app-error.js';
import { VehicleClassCatalogService } from '../../../reference-data/vehicle-classes/vehicle-class-catalog.service.js';
import {
  BRANCH_PROFILE_REPOSITORY,
  type BranchProfileRepository,
  type BranchProfileState,
} from './interfaces/branch-profile.repository.js';

/**
 * The gate for class-dependent work (instructors, vehicles, applications):
 * a branch can serve a vehicle class only when its profile has a licence and
 * the class is currently offered. Licence expiry never blocks: validity is the
 * school's responsibility. Removing an offering only affects new work.
 */
@Injectable()
export class BranchCapabilityService {
  constructor(
    @Inject(BRANCH_PROFILE_REPOSITORY)
    private readonly profiles: BranchProfileRepository,
    private readonly catalog: VehicleClassCatalogService,
  ) {}

  /** The caller has already verified access to (tenantId, branchId). */
  async assertCanServe(
    tenantId: string,
    branchId: string,
    vehicleClassCode: string,
  ): Promise<void> {
    const [vehicleClass] = await this.catalog.resolveCodes([vehicleClassCode]);
    const state = (await this.profiles.states(tenantId, [branchId])).get(
      branchId,
    );
    const blocker = servingBlocker(state ?? null, vehicleClass!.id);
    if (blocker === 'BRANCH_PROFILE_INCOMPLETE') {
      throw new AppError(
        'CONFLICT',
        'BRANCH_PROFILE_INCOMPLETE',
        'Record the branch driving-school licence in the branch profile first',
      );
    }
    if (blocker === 'VEHICLE_CLASS_NOT_OFFERED') {
      throw new AppError(
        'CONFLICT',
        'VEHICLE_CLASS_NOT_OFFERED',
        `This branch does not offer vehicle class ${vehicleClass!.code}`,
      );
    }
  }

  /**
   * The same rule for many branches at once (e.g. which branches could
   * borrow a vehicle): null means the branch can serve the class.
   */
  async blockersFor(
    tenantId: string,
    branchIds: string[],
    vehicleClassId: string,
  ): Promise<Map<string, ServingBlocker | null>> {
    const states = await this.profiles.states(tenantId, branchIds);
    return new Map(
      branchIds.map((id) => [
        id,
        servingBlocker(states.get(id) ?? null, vehicleClassId),
      ]),
    );
  }

  /**
   * The same rule for many classes in one branch (e.g. which classes an
   * application form can offer): null means the branch can serve the class.
   */
  async blockersForClasses(
    tenantId: string,
    branchId: string,
    vehicleClassIds: string[],
  ): Promise<Map<string, ServingBlocker | null>> {
    const state =
      (await this.profiles.states(tenantId, [branchId])).get(branchId) ?? null;
    return new Map(
      vehicleClassIds.map((id) => [id, servingBlocker(state, id)]),
    );
  }
}

/** Why a branch can't serve a class. */
export type ServingBlocker =
  'BRANCH_PROFILE_INCOMPLETE' | 'VEHICLE_CLASS_NOT_OFFERED';

/** The single rule: a recorded licence, and the class currently offered. */
export function servingBlocker(
  state: BranchProfileState | null,
  vehicleClassId: string,
): ServingBlocker | null {
  if (!state?.currentLicence) return 'BRANCH_PROFILE_INCOMPLETE';
  if (!state.offeredVehicleClassIds.includes(vehicleClassId)) {
    return 'VEHICLE_CLASS_NOT_OFFERED';
  }
  return null;
}
