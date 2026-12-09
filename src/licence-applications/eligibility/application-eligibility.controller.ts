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
import {
  toAcknowledgementHistoryResponse,
  toEligibilityReviewResponse,
} from './application-eligibility.response.js';
import { ApplicationEligibilityService } from './application-eligibility.service.js';
import { AcknowledgeGuidelinesDto } from './dto/acknowledge.dto.js';

const MANAGE = TenantPermission.APPLICATIONS_MANAGE;

/**
 * Advisory guideline reviews. They show age and height evidence, so they
 * need APPLICATIONS_MANAGE (front desk and above).
 */
@Controller('tenant/licence-applications/:id/eligibility')
@TenantAuth()
export class ApplicationEligibilityController {
  constructor(private readonly eligibility: ApplicationEligibilityService) {}

  @Get()
  @RequireTenantPermissions(MANAGE)
  async review(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return toEligibilityReviewResponse(
      await this.eligibility.review(actor, id),
    );
  }

  @Get('acknowledgements')
  @RequireTenantPermissions(MANAGE)
  async history(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return toAcknowledgementHistoryResponse(
      await this.eligibility.history(actor, id),
    );
  }

  /** Records reviews (all or nothing); idempotent for current ones. */
  @Post('acknowledgements')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(MANAGE)
  async acknowledge(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: AcknowledgeGuidelinesDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return toEligibilityReviewResponse(
      await this.eligibility.acknowledge(actor, id, body, meta),
    );
  }
}
