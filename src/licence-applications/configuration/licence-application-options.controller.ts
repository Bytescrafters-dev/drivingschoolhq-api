import { Controller, Get, Query } from '@nestjs/common';
import { IsUUID } from 'class-validator';
import {
  CurrentTenantUser,
  RequireTenantPermissions,
  TenantAuth,
} from '../../tenant/auth/common/decorators.js';
import type { AuthenticatedTenantUser } from '../../tenant/auth/interfaces/authenticated-tenant-user.js';
import {
  BranchScoped,
  CurrentBranch,
} from '../../tenant/branches/common/decorators.js';
import type { WorkingBranch } from '../../tenant/branches/interfaces/working-branch.js';
import { TenantPermission } from '../../tenant/permissions/tenant-permission.js';
import { LicenceApplicationOptionsService } from './licence-application-options.service.js';

export class ApplicationOptionsQuery {
  @IsUUID()
  applicationTypeId!: string;
}

/** Application types schools can use now (read-only global configuration). */
@Controller('tenant/licence-application-types')
@TenantAuth()
export class LicenceApplicationTypesController {
  constructor(private readonly options: LicenceApplicationOptionsService) {}

  @Get()
  @RequireTenantPermissions(TenantPermission.APPLICATIONS_VIEW)
  async list() {
    const types = await this.options.availableTypes();
    return {
      items: types.map(({ type, version }) => ({
        id: type.id,
        code: type.code,
        name: type.name,
        description: type.description,
        version: {
          id: version.id,
          versionNumber: version.versionNumber,
          effectiveFrom: version.effectiveFrom,
        },
      })),
    };
  }
}

@Controller('tenant/licence-applications')
@TenantAuth()
export class LicenceApplicationOptionsController {
  constructor(private readonly options: LicenceApplicationOptionsService) {}

  /** Creation form data for one type in the working branch. */
  @Get('options')
  @BranchScoped()
  @RequireTenantPermissions(TenantPermission.APPLICATIONS_MANAGE)
  async get(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @CurrentBranch() branch: WorkingBranch,
    @Query() query: ApplicationOptionsQuery,
  ) {
    const { version, vehicleClasses } = await this.options.options(
      actor,
      branch,
      query.applicationTypeId,
    );
    return { ...version, vehicleClasses };
  }
}
