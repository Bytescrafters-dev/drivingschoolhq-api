import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
} from '@nestjs/common';
import { ReqMeta, type RequestMeta } from '../../common/http/request-meta.js';
import {
  CurrentTenantUser,
  RequireTenantPermissions,
  TenantAuth,
} from '../../tenant/auth/common/decorators.js';
import type { AuthenticatedTenantUser } from '../../tenant/auth/interfaces/authenticated-tenant-user.js';
import { TenantPermission } from '../../tenant/permissions/tenant-permission.js';
import { toApplicationResultResponse } from '../applications/licence-application.response.js';
import { ApplicationFinalizationService } from './application-finalization.service.js';
import {
  AttachIssuanceDocumentDto,
  CompleteApplicationDto,
  CorrectIssuanceDto,
  RecordIssuanceDto,
  toCorrectInput,
  toRecordInput,
  VoidIssuanceDto,
} from './dto/licence-issuance.dto.js';
import {
  toIssuanceOverviewResponse,
  toReadinessResponse,
} from './licence-issuance.response.js';
import { LicenceIssuanceService } from './licence-issuance.service.js';

const VIEW = TenantPermission.APPLICATIONS_VIEW;
const RECORD = TenantPermission.LICENCE_ISSUANCE_RECORD;
const CORRECT = TenantPermission.LICENCE_ISSUANCE_CORRECT;

/**
 * The final step of an application (Stages → Licence issuance): the DMT
 * endorsement as evidence, the finalization readiness and "Mark licence
 * issued & complete application".
 */
@Controller('tenant/licence-applications/:id')
@TenantAuth()
export class ApplicationLicenceIssuanceController {
  constructor(
    private readonly issuance: LicenceIssuanceService,
    private readonly finalization: ApplicationFinalizationService,
  ) {}

  @Get('licence-issuance')
  @RequireTenantPermissions(VIEW)
  async overview(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return toIssuanceOverviewResponse(
      actor,
      await this.issuance.overview(actor, id),
    );
  }

  /** Records the DMT-endorsed learner permit (money owed doesn't block it). */
  @Post('licence-issuance')
  @RequireTenantPermissions(RECORD)
  async record(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: RecordIssuanceDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    await this.issuance.record(actor, id, toRecordInput(body), meta);
    return toIssuanceOverviewResponse(
      actor,
      await this.issuance.overview(actor, id),
    );
  }

  /** Label, blockers, issuance, open appointments, settlement, capabilities. */
  @Get('finalization-readiness')
  @RequireTenantPermissions(VIEW)
  async readiness(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    const r = await this.finalization.readiness(actor, id);
    return toReadinessResponse(
      actor,
      r,
      this.finalization.capabilities(actor, r),
    );
  }

  /** "Mark licence issued & complete application" (never automatic). */
  @Post('complete')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(TenantPermission.APPLICATIONS_COMPLETE)
  async complete(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CompleteApplicationDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return toApplicationResultResponse(
      await this.finalization.complete(
        actor,
        id,
        {
          expectedFinancialSequence: body.expectedFinancialSequence,
          financialDisposition: body.financialDisposition,
          financialReason: body.financialReason,
          notes: body.notes ?? null,
          licenceIssuanceId: body.licenceIssuanceId ?? null,
          evidence: body.evidence ? toRecordInput(body.evidence) : null,
        },
        meta,
      ),
    );
  }
}

/** Commands on one issuance record. */
@Controller('tenant/licence-issuances')
@TenantAuth()
export class LicenceIssuancesController {
  constructor(private readonly issuance: LicenceIssuanceService) {}

  /** Attach / replace the optional scan of the endorsed permit. */
  @Put(':issuanceId/document')
  @RequireTenantPermissions(RECORD)
  async document(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('issuanceId', ParseUUIDPipe) issuanceId: string,
    @Body() body: AttachIssuanceDocumentDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    const { applicationId } = await this.issuance.attachDocument(
      actor,
      issuanceId,
      body.fileId,
      meta,
    );
    return toIssuanceOverviewResponse(
      actor,
      await this.issuance.overview(actor, applicationId),
    );
  }

  /** A short-lived signed URL to the copy; refetch after it expires. */
  @Get(':issuanceId/file')
  @RequireTenantPermissions(RECORD)
  fileUrl(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('issuanceId', ParseUUIDPipe) issuanceId: string,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.issuance.fileUrl(actor, issuanceId, meta);
  }

  @Post(':issuanceId/correct')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(CORRECT)
  async correct(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('issuanceId', ParseUUIDPipe) issuanceId: string,
    @Body() body: CorrectIssuanceDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    const { applicationId } = await this.issuance.correct(
      actor,
      issuanceId,
      toCorrectInput(body),
      meta,
    );
    return toIssuanceOverviewResponse(
      actor,
      await this.issuance.overview(actor, applicationId),
    );
  }

  @Post(':issuanceId/void')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(CORRECT)
  async void(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('issuanceId', ParseUUIDPipe) issuanceId: string,
    @Body() body: VoidIssuanceDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    const { applicationId } = await this.issuance.void(
      actor,
      issuanceId,
      body,
      meta,
    );
    return toIssuanceOverviewResponse(
      actor,
      await this.issuance.overview(actor, applicationId),
    );
  }
}
