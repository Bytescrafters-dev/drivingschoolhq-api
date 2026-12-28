import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ReqMeta, type RequestMeta } from '../../common/http/request-meta.js';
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
import {
  CloseLicenceApplicationDto,
  CreateLicenceApplicationDto,
  HoldLicenceApplicationDto,
  ListLicenceApplicationsQuery,
  SetApplicationLabelDto,
  SetDmtApplicationDateDto,
  UpdateLicenceApplicationDto,
} from './dto/licence-application.dto.js';
import { statusesFor } from './interfaces/licence-application.repository.js';
import {
  toApplicationResultResponse,
  toApplicationSummaryResponse,
} from './licence-application.response.js';
import { LicenceApplicationsService } from './licence-applications.service.js';

const VIEW = TenantPermission.APPLICATIONS_VIEW;
const MANAGE = TenantPermission.APPLICATIONS_MANAGE;

/**
 * Licence applications. X-Branch-Id is used by the list and by creation (the
 * new application's branch) only; routes by id use the application's own
 * branch and the actor's access to it.
 */
@Controller('tenant/licence-applications')
@TenantAuth()
export class LicenceApplicationsController {
  constructor(private readonly applications: LicenceApplicationsService) {}

  @Get()
  @BranchScoped()
  @RequireTenantPermissions(VIEW)
  async list(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @CurrentBranch() branch: WorkingBranch,
    @Query() query: ListLicenceApplicationsQuery,
  ) {
    const { status, ...rest } = query;
    const { items, total } = await this.applications.list(actor, branch, {
      ...rest,
      statuses: statusesFor(status),
    });
    return {
      items: items.map(toApplicationSummaryResponse),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  @Post()
  @BranchScoped()
  @RequireTenantPermissions(MANAGE)
  async create(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @CurrentBranch() branch: WorkingBranch,
    @Body() body: CreateLicenceApplicationDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return toApplicationResultResponse(
      await this.applications.create(actor, branch, body, meta),
    );
  }

  @Get(':id')
  @RequireTenantPermissions(VIEW)
  async get(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return toApplicationResultResponse(await this.applications.get(actor, id));
  }

  /** The pinned regulatory configuration (school view). */
  @Get(':id/configuration')
  @RequireTenantPermissions(VIEW)
  configuration(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.applications.configuration(actor, id);
  }

  @Get(':id/applicant-photo')
  @RequireTenantPermissions(VIEW)
  applicantPhoto(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.applications.applicantPhotoUrl(actor, id);
  }

  @Patch(':id')
  @RequireTenantPermissions(MANAGE)
  async update(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateLicenceApplicationDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return toApplicationResultResponse(
      await this.applications.updateDraft(actor, id, body, meta),
    );
  }

  @Post(':id/refresh-applicant-snapshot')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(MANAGE)
  async refreshSnapshot(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @ReqMeta() meta: RequestMeta,
  ) {
    return toApplicationResultResponse(
      await this.applications.refreshApplicantSnapshot(actor, id, meta),
    );
  }

  /** The DMT lodgement block: `{ date, barcode? }`. */
  @Put(':id/dmt-application-date')
  @RequireTenantPermissions(MANAGE)
  async setDmtDate(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: SetDmtApplicationDateDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return toApplicationResultResponse(
      await this.applications.setDmtLodgement(
        actor,
        id,
        { date: body.date, barcode: body.barcode },
        meta,
      ),
    );
  }

  /** Selects or clears one colour label; returns the resulting set. */
  @Patch(':id/labels')
  @RequireTenantPermissions(MANAGE)
  async setLabel(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: SetApplicationLabelDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return {
      labels: await this.applications.setColorLabel(
        actor,
        id,
        { color: body.color, selected: body.selected },
        meta,
      ),
    };
  }

  /** DRAFT → ACTIVE (price, photo and current guideline reviews needed). */
  @Post(':id/activate')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(MANAGE)
  async activate(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @ReqMeta() meta: RequestMeta,
  ) {
    return toApplicationResultResponse(
      await this.applications.activate(actor, id, meta),
    );
  }

  @Post(':id/hold')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(MANAGE)
  async hold(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: HoldLicenceApplicationDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return toApplicationResultResponse(
      await this.applications.hold(actor, id, body.reason, meta),
    );
  }

  @Post(':id/resume')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(MANAGE)
  async resume(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @ReqMeta() meta: RequestMeta,
  ) {
    return toApplicationResultResponse(
      await this.applications.resume(actor, id, meta),
    );
  }

  /**
   * Drafts: APPLICATIONS_MANAGE; activated applications: APPLICATIONS_ADMIN.
   * Nothing may stay owed: collect or refund first, or waive the outstanding
   * amount with WAIVE_OUTSTANDING, financialReason and
   * expectedFinancialSequence (APPLICATION_BALANCE_WAIVE).
   */
  @Post(':id/cancel')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(MANAGE)
  async cancel(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CloseLicenceApplicationDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return toApplicationResultResponse(
      await this.applications.cancel(actor, id, body, meta),
    );
  }

  @Post(':id/abandon')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(TenantPermission.APPLICATIONS_ADMIN)
  async abandon(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CloseLicenceApplicationDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return toApplicationResultResponse(
      await this.applications.abandon(actor, id, body, meta),
    );
  }
}

/** A customer's application history (branches the actor can access). */
@Controller('tenant/customers/:id/licence-applications')
@TenantAuth()
export class CustomerLicenceApplicationsController {
  constructor(private readonly applications: LicenceApplicationsService) {}

  @Get()
  @RequireTenantPermissions(VIEW)
  async list(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    const items = await this.applications.customerHistory(actor, id);
    return { items: items.map(toApplicationSummaryResponse) };
  }
}
