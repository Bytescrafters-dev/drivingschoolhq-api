import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../common/clock/clock.js';
import { AppError } from '../../common/errors/app-error.js';
import type { ClassRef } from '../../platform/regulatory/interfaces/regulatory-config.js';
import type { PublishedConfiguration } from '../../platform/regulatory/published-configuration.js';
import {
  type AvailableApplicationType,
  RegulatoryConfigReader,
} from '../../platform/regulatory/regulatory-config-reader.service.js';
import type { AuthenticatedTenantUser } from '../../tenant/auth/interfaces/authenticated-tenant-user.js';
import type { WorkingBranch } from '../../tenant/branches/interfaces/working-branch.js';
import {
  BranchCapabilityService,
  type ServingBlocker,
} from '../../tenant/branches/profile/branch-capability.service.js';

export interface ClassOption extends ClassRef {
  /** Allowed by the configuration and offered by the working branch. */
  available: boolean;
  /** Why the branch can't take applications for it (null when available). */
  unavailableReason: ServingBlocker | null;
}

export interface ApplicationOptions {
  version: PublishedConfiguration;
  vehicleClasses: ClassOption[];
}

/**
 * What a school can open an application for, from the published global
 * configuration. Read-only; the branch comes from the trusted X-Branch-Id.
 */
@Injectable()
export class LicenceApplicationOptionsService {
  constructor(
    private readonly config: RegulatoryConfigReader,
    private readonly capability: BranchCapabilityService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  availableTypes(): Promise<AvailableApplicationType[]> {
    return this.config.availableTypes(this.clock.now());
  }

  /**
   * The version new applications of this type use now, with the version's
   * classes marked available or not for the working branch. Creation checks
   * the same rule again; this is guidance for the form.
   */
  async options(
    actor: AuthenticatedTenantUser,
    branch: WorkingBranch,
    applicationTypeId: string,
  ): Promise<ApplicationOptions> {
    const version = await this.config.applicableVersion(
      applicationTypeId,
      this.clock.now(),
    );
    if (!version) {
      throw new AppError(
        'NOT_FOUND',
        'APPLICATION_TYPE_NOT_AVAILABLE',
        'This application type is not available for new applications',
      );
    }
    const blockers = await this.capability.blockersForClasses(
      actor.tenantId,
      branch.id,
      version.vehicleClasses.map((c) => c.id),
    );
    return {
      version,
      vehicleClasses: version.vehicleClasses.map((c) => {
        const blocker = blockers.get(c.id) ?? null;
        return {
          ...c,
          available: blocker === null,
          unavailableReason: blocker,
        };
      }),
    };
  }
}
