import { Inject, Injectable } from '@nestjs/common';
import { AppError } from '../../common/errors/app-error.js';
import type { VehicleClass } from '../../reference-data/vehicle-classes/interfaces/vehicle-class.repository.js';
import { VehicleClassCatalogService } from '../../reference-data/vehicle-classes/vehicle-class-catalog.service.js';
import { BranchCapabilityService } from '../../tenant/branches/profile/branch-capability.service.js';
import { InstructorCapabilityService } from '../../tenant/instructors/instructor-capability.service.js';
import {
  VEHICLE_REPOSITORY,
  type Vehicle,
  type VehicleRepository,
} from '../../tenant/vehicles/interfaces/vehicle.repository.js';
import { VehicleCapabilityService } from '../../tenant/vehicles/vehicle-capability.service.js';
import type { Period } from '../training-schedule/domain/training-period.js';
import { groupBy } from './domain/group-by.js';
import type {
  AssignmentRow,
  SessionRow,
} from './interfaces/practical-training.repository.js';

/**
 * The branch, vehicle and instructor rules a practical session depends on,
 * asked of the modules that own them. They can change without the session
 * changing, so an earlier acceptance never proves they still hold.
 */
@Injectable()
export class PracticalResourcesService {
  constructor(
    private readonly catalog: VehicleClassCatalogService,
    private readonly branches: BranchCapabilityService,
    private readonly instructors: InstructorCapabilityService,
    private readonly vehicleCapability: VehicleCapabilityService,
    @Inject(VEHICLE_REPOSITORY) private readonly vehicles: VehicleRepository,
  ) {}

  async classById(id: string): Promise<VehicleClass> {
    return (await this.catalog.list()).find((c) => c.id === id)!;
  }

  async classIdOf(code: string): Promise<string> {
    return (await this.catalog.resolveCodes([code]))[0]!.id;
  }

  /** A class the branch offers and is licensed for. */
  async servedClass(
    tenantId: string,
    branchId: string,
    code: string,
  ): Promise<VehicleClass> {
    const [vehicleClass] = await this.catalog.resolveCodes([code]);
    await this.branches.assertCanServe(tenantId, branchId, vehicleClass!.code);
    return vehicleClass!;
  }

  /** Completed profile, qualified for the class, working in the branch. */
  async assertCanTeach(
    session: { tenantId: string; branchId: string; vehicleClassId: string },
    instructorProfileId: string,
  ): Promise<void> {
    const { code } = await this.classById(session.vehicleClassId);
    await this.instructors.assertCanTeach(
      session.tenantId,
      instructorProfileId,
      session.branchId,
      code,
    );
  }

  /** Locks the vehicle; it must be usable for the whole planned period. */
  async reserveVehicle(
    plan: { tenantId: string; branchId: string; vehicleClassId: string },
    vehicleId: string,
    period: Period,
    excludeSessionId?: string,
  ): Promise<Vehicle> {
    const vehicle = await this.lockVehicle(plan.tenantId, vehicleId);
    await this.vehicleCapability.assertUsableDuring(
      vehicle,
      plan.branchId,
      plan.vehicleClassId,
      period,
      excludeSessionId,
    );
    return vehicle;
  }

  /** Usable by the branch right now (handed over, in service). */
  async assertVehicleUsableNow(
    session: SessionRow,
    vehicleId: string,
  ): Promise<void> {
    const { code } = await this.classById(session.vehicleClassId);
    await this.vehicleCapability.assertUsableAt(
      session.tenantId,
      vehicleId,
      session.branchId,
      code,
    );
  }

  async lockVehicle(tenantId: string, vehicleId: string): Promise<Vehicle> {
    const vehicle = await this.vehicles.lockById(tenantId, vehicleId);
    if (!vehicle) {
      throw new AppError('NOT_FOUND', 'VEHICLE_NOT_FOUND', 'Vehicle not found');
    }
    return vehicle;
  }

  /**
   * Why each session's vehicle or instructor can't serve it any more (null:
   * both still can). A few queries for a whole page. Only sessions with a
   * vehicle and an assignment are considered.
   */
  async blockers(
    tenantId: string,
    items: { session: SessionRow; assignment: AssignmentRow | null }[],
  ): Promise<Map<string, string | null>> {
    const complete = items.filter((i) => i.session.vehicleId && i.assignment);
    const result = new Map<string, string | null>();
    if (complete.length === 0) return result;
    const vehicles = await this.vehicleCapability.plannedBlockers(
      tenantId,
      complete.map(({ session }) => ({
        sessionId: session.id,
        vehicleId: session.vehicleId!,
        branchId: session.branchId,
        vehicleClassId: session.vehicleClassId,
        period: {
          startsAt: session.scheduledStartAt,
          endsAt: session.scheduledEndAt,
        },
      })),
    );
    const groups = groupBy(
      complete,
      ({ session }) => `${session.branchId}:${session.vehicleClassId}`,
    );
    for (const group of groups.values()) {
      const { branchId, vehicleClassId } = group[0]!.session;
      const unserved =
        (
          await this.branches.blockersForClasses(tenantId, branchId, [
            vehicleClassId,
          ])
        ).get(vehicleClassId) ?? null;
      const teachers = new Map(
        (
          await this.instructors.candidatesFor(
            tenantId,
            branchId,
            vehicleClassId,
          )
        ).map((c) => [c.person.profile?.id, c.blocker]),
      );
      for (const { session, assignment } of group) {
        const teacher = teachers.get(assignment!.instructorProfileId);
        result.set(
          session.id,
          unserved ??
            vehicles.get(session.id) ??
            (teacher === undefined ? 'INSTRUCTOR_NOT_IN_BRANCH' : teacher),
        );
      }
    }
    return result;
  }
}
