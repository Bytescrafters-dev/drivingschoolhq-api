import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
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
  AttachFileDto,
  calendarDate,
  ContinuityDto,
  CorrectPermitDto,
  DateQuery,
  EndorseDto,
  FeeDto,
  ReasonDto,
  RecordPermitDto,
  StatusChangeDto,
  SubsequentPermitDto,
  toContinuityInput,
  toCorrectionInput,
  toEntitlementInput,
  toFeeInput,
  toRecordInput,
  toStatusChangeInput,
  toSubsequentInput,
} from './dto/learner-permit.dto.js';
import {
  toClassReadinessResponse,
  toMinimalReadinessResponse,
  toPermitOverviewResponse,
  toPermitResponse,
} from './learner-permit.response.js';
import { LearnerPermitReadinessService } from './learner-permit-readiness.service.js';
import {
  type CommandOutcome,
  LearnerPermitsService,
} from './learner-permits.service.js';

const VIEW = TenantPermission.LEARNER_PERMIT_VIEW;
const MANAGE = TenantPermission.LEARNER_PERMIT_MANAGE;
const CORRECT = TenantPermission.LEARNER_PERMIT_CORRECT;

/** Learner permits of one application (its own branch). */
@Controller('tenant/licence-applications/:id')
@TenantAuth()
export class ApplicationLearnerPermitsController {
  constructor(private readonly permits: LearnerPermitsService) {}

  /** Coverage, per-class validity and timing for the date, and history. */
  @Get('learner-permits')
  @RequireTenantPermissions(VIEW)
  async overview(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: DateQuery,
  ) {
    return toPermitOverviewResponse(
      actor,
      await this.permits.overview(actor, id, calendarDate(query.date)),
    );
  }

  /** Per-class readiness for a date (never "eligible"). */
  @Get('learner-permits/readiness')
  @RequireTenantPermissions(VIEW)
  async readiness(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: DateQuery,
  ) {
    return {
      classes: (
        await this.permits.readinessOf(actor, id, calendarDate(query.date))
      ).map(toClassReadinessResponse),
    };
  }

  /** Records a permit the DMT issued. */
  @Post('learner-permits')
  @RequireTenantPermissions(MANAGE)
  async record(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: RecordPermitDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return commandResponse(
      actor,
      this.permits,
      await this.permits.record(actor, id, toRecordInput(body), meta),
    );
  }

  /**
   * The minimal per-class projection (e.g. for instructors): validity, the
   * effective expiry and restrictions; no permit number, notes or copy.
   */
  @Get('vehicle-classes/:classId/permit-readiness')
  @RequireTenantPermissions(TenantPermission.APPLICATIONS_VIEW)
  async classReadiness(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('classId', ParseUUIDPipe) classId: string,
    @Query() query: DateQuery,
  ) {
    return toMinimalReadinessResponse(
      LearnerPermitReadinessService.minimal(
        await this.permits.classReadiness(
          actor,
          id,
          classId,
          calendarDate(query.date),
        ),
      ),
    );
  }
}

/** Commands by permit / entitlement id. */
@Controller('tenant/learner-permits')
@TenantAuth()
export class LearnerPermitsController {
  constructor(private readonly permits: LearnerPermitsService) {}

  @Get(':permitId')
  @RequireTenantPermissions(VIEW)
  async permit(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('permitId', ParseUUIDPipe) permitId: string,
  ) {
    return toPermitResponse(actor, await this.permits.permit(actor, permitId));
  }

  /** A short-lived signed URL to the copy; refetch after it expires. */
  @Get(':permitId/file')
  @RequireTenantPermissions(MANAGE)
  fileUrl(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('permitId', ParseUUIDPipe) permitId: string,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.permits.fileUrl(actor, permitId, meta);
  }

  /** The DMT endorsed more classes on this permit. */
  @Post(':permitId/entitlements')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(MANAGE)
  async endorse(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('permitId', ParseUUIDPipe) permitId: string,
    @Body() body: EndorseDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.result(
      actor,
      await this.permits.endorse(
        actor,
        permitId,
        body.entitlements.map(toEntitlementInput),
        meta,
      ),
    );
  }

  /** A replacement, extension or reissue following this permit. */
  @Post(':permitId/subsequent')
  @RequireTenantPermissions(MANAGE)
  async subsequent(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('permitId', ParseUUIDPipe) permitId: string,
    @Body() body: SubsequentPermitDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.result(
      actor,
      await this.permits.subsequent(
        actor,
        permitId,
        toSubsequentInput(body),
        meta,
      ),
    );
  }

  /** The agreed fee for a subsequent permit, added later. */
  @Post(':permitId/fee')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(TenantPermission.APPLICATION_PRICE_REVISE)
  async fee(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('permitId', ParseUUIDPipe) permitId: string,
    @Body() body: FeeDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.result(
      actor,
      await this.permits.addFee(actor, permitId, toFeeInput(body), meta),
    );
  }

  @Post(':permitId/file')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(MANAGE)
  async attachFile(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('permitId', ParseUUIDPipe) permitId: string,
    @Body() body: AttachFileDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.result(
      actor,
      await this.permits.attachFile(actor, permitId, body.fileId, meta),
    );
  }

  @Post(':permitId/correct')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(CORRECT)
  async correct(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('permitId', ParseUUIDPipe) permitId: string,
    @Body() body: CorrectPermitDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.result(
      actor,
      await this.permits.correct(
        actor,
        permitId,
        toCorrectionInput(body),
        meta,
      ),
    );
  }

  /** An official cancellation / revocation the DMT reported. */
  @Post(':permitId/record-status-change')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(CORRECT)
  async statusChange(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('permitId', ParseUUIDPipe) permitId: string,
    @Body() body: StatusChangeDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.result(
      actor,
      await this.permits.recordStatusChange(
        actor,
        permitId,
        toStatusChangeInput(body),
        meta,
      ),
    );
  }

  /** Entered in error (local only, never an official revocation). */
  @Post(':permitId/void')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(CORRECT)
  async void(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('permitId', ParseUUIDPipe) permitId: string,
    @Body() body: ReasonDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.result(
      actor,
      await this.permits.void(actor, permitId, body.reason, meta),
    );
  }

  @Post('entitlements/:entitlementId/confirm-continuity')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(MANAGE)
  async confirmContinuity(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('entitlementId', ParseUUIDPipe) entitlementId: string,
    @Body() body: ContinuityDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.result(
      actor,
      await this.permits.confirmContinuity(
        actor,
        entitlementId,
        toContinuityInput(body),
        meta,
      ),
    );
  }

  /** The class was withdrawn and added back: its entitlement still applies. */
  @Post('entitlements/:entitlementId/reconfirm')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(MANAGE)
  async reconfirm(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('entitlementId', ParseUUIDPipe) entitlementId: string,
    @Body() body: ReasonDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.result(
      actor,
      await this.permits.reconfirm(actor, entitlementId, body.reason, meta),
    );
  }

  private result(actor: AuthenticatedTenantUser, outcome: CommandOutcome) {
    return commandResponse(actor, this.permits, outcome);
  }
}

async function commandResponse(
  actor: AuthenticatedTenantUser,
  permits: LearnerPermitsService,
  outcome: CommandOutcome,
) {
  return {
    permitId: outcome.permitId,
    financialReviewRequired: outcome.financialReviewRequired ?? false,
    uncoveredClassCodes: outcome.uncoveredClassCodes ?? [],
    learnerPermits: toPermitOverviewResponse(
      actor,
      await permits.overview(actor, outcome.applicationId),
    ),
  };
}
