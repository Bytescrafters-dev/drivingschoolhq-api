import { Body, Controller, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ReqMeta, type RequestMeta } from '../../common/http/request-meta.js';
import {
  CurrentTenantUser,
  RequireTenantPermissions,
  TenantAuth,
} from '../../tenant/auth/common/decorators.js';
import type { AuthenticatedTenantUser } from '../../tenant/auth/interfaces/authenticated-tenant-user.js';
import { TenantPermission } from '../../tenant/permissions/tenant-permission.js';
import { toApplicationResultResponse } from '../applications/licence-application.response.js';
import { ApplicationClassAmendmentsService } from './application-class-amendments.service.js';
import { ClassAmendmentDto } from './dto/class-amendment.dto.js';

/** Adding or withdrawing classes, with the package price confirmed. */
@Controller('tenant/licence-applications/:id/class-amendments')
@TenantAuth()
export class ApplicationClassAmendmentsController {
  constructor(private readonly amendments: ApplicationClassAmendmentsService) {}

  @Post()
  @RequireTenantPermissions(TenantPermission.APPLICATIONS_MANAGE)
  async amend(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ClassAmendmentDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return toApplicationResultResponse(
      await this.amendments.amend(actor, id, body, meta),
    );
  }
}
