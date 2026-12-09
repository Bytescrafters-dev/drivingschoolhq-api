import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { ReqMeta, type RequestMeta } from '../../common/http/request-meta.js';
import {
  CurrentTenantUser,
  RequireTenantPermissions,
  TenantAuth,
} from '../../tenant/auth/common/decorators.js';
import type { AuthenticatedTenantUser } from '../../tenant/auth/interfaces/authenticated-tenant-user.js';
import { TenantPermission } from '../../tenant/permissions/tenant-permission.js';
import { tenantRoleHasPermissions } from '../../tenant/permissions/tenant-role-permissions.js';
import { toStagesResponse } from './application-stage.response.js';
import { ApplicationStagesService } from './application-stages.service.js';
import { StageDeterminationDto } from './dto/stage-determination.dto.js';

/** An application's stages (routes use the application's own branch). */
@Controller('tenant/licence-applications/:id/stages')
@TenantAuth()
export class ApplicationStagesController {
  constructor(private readonly stages: ApplicationStagesService) {}

  @Get()
  @RequireTenantPermissions(TenantPermission.APPLICATIONS_VIEW)
  async list(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return toStagesResponse(
      await this.stages.list(actor, id),
      canViewMedical(actor),
    );
  }

  /** Records how a CONDITIONAL stage was confirmed with the DMT. */
  @Post(':stageId/determination')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(TenantPermission.APPLICATIONS_MANAGE)
  async determine(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('stageId', ParseUUIDPipe) stageId: string,
    @Body() body: StageDeterminationDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return toStagesResponse(
      await this.stages.determine(actor, id, stageId, body, meta),
      canViewMedical(actor),
    );
  }
}

const canViewMedical = (actor: AuthenticatedTenantUser) =>
  tenantRoleHasPermissions(actor.role, [
    TenantPermission.MEDICAL_ASSESSMENTS_VIEW,
  ]);
