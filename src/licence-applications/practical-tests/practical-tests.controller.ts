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
  AbsentDto,
  calendarDate,
  CheckInDto,
  ConductedDto,
  CorrectPracticalTestDto,
  DateQuery,
  FeeDto,
  FollowUpQuery,
  HistoryQuery,
  LookupDto,
  RaiseReviewDto,
  ReasonDto,
  RequiredDateQuery,
  ReschedulePracticalTestDto,
  ResolveReviewDto,
  RecordResultDto,
  SchedulePracticalTestsDto,
  SelectVehicleDto,
  toCorrectionInput,
  toDetails,
  toResultInput,
  toVehicle,
  TrialDayQuery,
  UpdateDetailsDto,
  UpdateDetailsManyDto,
} from './dto/practical-test.dto.js';
import {
  toAttemptResponse,
  toCandidateResponse,
  toDayResponse,
  toFollowUpResponse,
  toPracticalTestOverviewResponse,
  toReadinessResponse,
} from './practical-test.response.js';
import { PracticalTestWorkspaceService } from './practical-test-workspace.service.js';
import {
  type CommandOutcome,
  PracticalTestsService,
} from './practical-tests.service.js';

const VIEW = TenantPermission.PRACTICAL_TEST_VIEW;
const SCHEDULE = TenantPermission.PRACTICAL_TEST_SCHEDULE;
const RECORD = TenantPermission.PRACTICAL_TEST_RECORD;
const CORRECT = TenantPermission.PRACTICAL_TEST_CORRECT;

/** Practical tests of one application (its own branch). */
@Controller('tenant/licence-applications/:id/practical-tests')
@TenantAuth()
export class ApplicationPracticalTestsController {
  constructor(
    private readonly tests: PracticalTestsService,
    private readonly workspace: PracticalTestWorkspaceService,
  ) {}

  @Get()
  @RequireTenantPermissions(VIEW)
  async overview(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: HistoryQuery,
  ) {
    const page = { page: query.page, pageSize: query.pageSize };
    return toPracticalTestOverviewResponse(
      actor,
      await this.tests.overview(actor, id, page),
      page,
    );
  }

  /** Per class blockers and warnings for a proposed trial date (never "eligible"). */
  @Get('readiness')
  @RequireTenantPermissions(SCHEDULE)
  async readiness(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: RequiredDateQuery,
  ) {
    const at = calendarDate(query.date);
    return toReadinessResponse(at, await this.tests.readinessAt(actor, id, at));
  }

  /** The applicant's trial-day card (opened from the list). */
  @Get('trial-day')
  @RequireTenantPermissions(VIEW)
  async trialDay(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: DateQuery,
  ) {
    return toCandidateResponse(
      actor,
      await this.workspace.candidate(actor, id, calendarDate(query.date)),
    );
  }

  /** One or more classes, each its own dated attempt; all or nothing. */
  @Post('schedule')
  @RequireTenantPermissions(SCHEDULE)
  async schedule(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: SchedulePracticalTestsDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return commandResponse(
      actor,
      this.tests,
      await this.tests.schedule(
        actor,
        id,
        {
          requestId: body.requestId,
          acknowledgement: body.acknowledgement ?? null,
          classes: body.classes.map((c) => ({
            ...toDetails(c),
            applicationVehicleClassId: c.applicationVehicleClassId,
            scheduledDate: calendarDate(c.scheduledDate),
            vehicle: c.vehicle ? toVehicle(c.vehicle) : null,
          })),
        },
        meta,
      ),
    );
  }
}

/** The branch's Practical Tests workspace and commands by attempt id. */
@Controller('tenant/practical-tests')
@TenantAuth()
export class PracticalTestsController {
  constructor(
    private readonly tests: PracticalTestsService,
    private readonly workspace: PracticalTestWorkspaceService,
  ) {}

  /** The trial day(s), grouped by applicant (default: today in Sri Lanka). */
  @Get()
  @BranchScoped()
  @RequireTenantPermissions(VIEW)
  async list(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @CurrentBranch() branch: WorkingBranch,
    @Query() query: TrialDayQuery,
  ) {
    return toDayResponse(
      actor,
      await this.workspace.day(actor, branch, {
        date: calendarDate(query.date),
        from: calendarDate(query.from),
        to: calendarDate(query.to),
        status: query.status,
        vehicleClassCode: query.vehicleClassCode,
        location: query.location,
        search: query.search,
        page: query.page,
        pageSize: query.pageSize,
      }),
    );
  }

  @Get('follow-ups')
  @BranchScoped()
  @RequireTenantPermissions(VIEW)
  async followUps(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @CurrentBranch() branch: WorkingBranch,
    @Query() query: FollowUpQuery,
  ) {
    return toFollowUpResponse(
      actor,
      await this.workspace.followUps(actor, branch, query.mode, {
        page: query.page,
        pageSize: query.pageSize,
      }),
    );
  }

  /** QR scan or typed number → the applicant's card for the date. Read-only. */
  @Post('lookup')
  @HttpCode(HttpStatus.OK)
  @BranchScoped()
  @RequireTenantPermissions(VIEW)
  async lookup(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @CurrentBranch() branch: WorkingBranch,
    @Body() body: LookupDto,
  ) {
    return toCandidateResponse(
      actor,
      await this.workspace.lookup(actor, branch, {
        code: body.code,
        applicationNumber: body.applicationNumber,
        date: calendarDate(body.date),
      }),
    );
  }

  /** Arrival for some class attempts of one applicant. */
  @Post('check-in')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(RECORD)
  async checkInMany(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Body() body: CheckInDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return commandResponse(
      actor,
      this.tests,
      await this.tests.checkIn(actor, body.attemptIds, meta),
    );
  }

  /** The same details on several attempts of the branch (e.g. the location). */
  @Post('details')
  @HttpCode(HttpStatus.OK)
  @BranchScoped()
  @RequireTenantPermissions(SCHEDULE)
  async detailsMany(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @CurrentBranch() branch: WorkingBranch,
    @Body() body: UpdateDetailsManyDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.tests.updateDetailsMany(
      actor,
      branch,
      body.attemptIds,
      toDetails(body),
      meta,
    );
  }

  @Get(':attemptId')
  @RequireTenantPermissions(VIEW)
  async attempt(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('attemptId', ParseUUIDPipe) attemptId: string,
  ) {
    return toAttemptResponse(actor, await this.tests.attempt(actor, attemptId));
  }

  @Post(':attemptId/reschedule')
  @RequireTenantPermissions(SCHEDULE)
  async reschedule(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('attemptId', ParseUUIDPipe) attemptId: string,
    @Body() body: ReschedulePracticalTestDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return commandResponse(
      actor,
      this.tests,
      await this.tests.reschedule(
        actor,
        attemptId,
        {
          ...toDetails(body),
          requestId: body.requestId,
          reason: body.reason,
          scheduledDate: calendarDate(body.scheduledDate),
          ...(body.vehicle !== undefined
            ? { vehicle: body.vehicle ? toVehicle(body.vehicle) : null }
            : {}),
          acknowledgement: body.acknowledgement ?? null,
        },
        meta,
      ),
    );
  }

  @Post(':attemptId/cancel')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(SCHEDULE)
  async cancel(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('attemptId', ParseUUIDPipe) attemptId: string,
    @Body() body: ReasonDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return commandResponse(
      actor,
      this.tests,
      await this.tests.cancel(actor, attemptId, body.reason, meta),
    );
  }

  @Post(':attemptId/details')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(SCHEDULE)
  async details(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('attemptId', ParseUUIDPipe) attemptId: string,
    @Body() body: UpdateDetailsDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return commandResponse(
      actor,
      this.tests,
      await this.tests.updateDetails(
        actor,
        attemptId,
        { ...toDetails(body), expectedVersion: body.expectedVersion },
        meta,
      ),
    );
  }

  @Put(':attemptId/vehicle')
  @RequireTenantPermissions(RECORD)
  async vehicle(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('attemptId', ParseUUIDPipe) attemptId: string,
    @Body() body: SelectVehicleDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return commandResponse(
      actor,
      this.tests,
      await this.tests.selectVehicle(
        actor,
        attemptId,
        {
          vehicle: toVehicle(body.vehicle),
          expectedVersion: body.expectedVersion,
        },
        meta,
      ),
    );
  }

  @Post(':attemptId/check-in')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(RECORD)
  async checkIn(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('attemptId', ParseUUIDPipe) attemptId: string,
    @ReqMeta() meta: RequestMeta,
  ) {
    return commandResponse(
      actor,
      this.tests,
      await this.tests.checkIn(actor, [attemptId], meta),
    );
  }

  @Post(':attemptId/mark-absent')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(RECORD)
  async markAbsent(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('attemptId', ParseUUIDPipe) attemptId: string,
    @Body() body: AbsentDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return commandResponse(
      actor,
      this.tests,
      await this.tests.markAbsent(actor, attemptId, body.notes, meta),
    );
  }

  @Post(':attemptId/mark-conducted')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(RECORD)
  async markConducted(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('attemptId', ParseUUIDPipe) attemptId: string,
    @Body() body: ConductedDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return commandResponse(
      actor,
      this.tests,
      await this.tests.markConducted(
        actor,
        attemptId,
        calendarDate(body.actualTestDate),
        meta,
      ),
    );
  }

  @Post(':attemptId/mark-not-conducted')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(RECORD)
  async markNotConducted(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('attemptId', ParseUUIDPipe) attemptId: string,
    @Body() body: ReasonDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return commandResponse(
      actor,
      this.tests,
      await this.tests.markNotConducted(actor, attemptId, body.reason, meta),
    );
  }

  /** The official result (no instructor qualification or assignment involved). */
  @Post(':attemptId/result')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(RECORD)
  async result(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('attemptId', ParseUUIDPipe) attemptId: string,
    @Body() body: RecordResultDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return commandResponse(
      actor,
      this.tests,
      await this.tests.recordResult(
        actor,
        attemptId,
        toResultInput(body),
        meta,
      ),
    );
  }

  @Post(':attemptId/re-examination-fee')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(TenantPermission.APPLICATION_PRICE_REVISE)
  async fee(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('attemptId', ParseUUIDPipe) attemptId: string,
    @Body() body: FeeDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return commandResponse(
      actor,
      this.tests,
      await this.tests.reExaminationFee(actor, attemptId, body, meta),
    );
  }

  @Post(':attemptId/correct')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(CORRECT)
  async correct(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('attemptId', ParseUUIDPipe) attemptId: string,
    @Body() body: CorrectPracticalTestDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return commandResponse(
      actor,
      this.tests,
      await this.tests.correct(actor, attemptId, toCorrectionInput(body), meta),
    );
  }

  @Post(':attemptId/review')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(CORRECT)
  async raiseReview(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('attemptId', ParseUUIDPipe) attemptId: string,
    @Body() body: RaiseReviewDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return commandResponse(
      actor,
      this.tests,
      await this.tests.raiseReview(actor, attemptId, body, meta),
    );
  }

  @Post(':attemptId/resolve-review')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(CORRECT)
  async resolveReview(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('attemptId', ParseUUIDPipe) attemptId: string,
    @Body() body: ResolveReviewDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return commandResponse(
      actor,
      this.tests,
      await this.tests.resolveReview(actor, attemptId, body.notes, meta),
    );
  }
}

/** Every command returns its outcome flags and the application's overview. */
async function commandResponse(
  actor: AuthenticatedTenantUser,
  tests: PracticalTestsService,
  outcome: CommandOutcome,
) {
  const page = { page: 1, pageSize: 20 };
  return {
    attemptIds: outcome.attemptIds,
    reviewRequired: outcome.reviewRequired ?? false,
    financialReviewRequired: outcome.financialReviewRequired ?? false,
    practicalTests: toPracticalTestOverviewResponse(
      actor,
      await tests.overview(actor, outcome.applicationId, page),
      page,
    ),
  };
}
