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
import {
  BranchScoped,
  CurrentBranch,
} from '../../tenant/branches/common/decorators.js';
import type { WorkingBranch } from '../../tenant/branches/interfaces/working-branch.js';
import { TenantPermission } from '../../tenant/permissions/tenant-permission.js';
import {
  calendarDate,
  CancelWrittenTestDto,
  CorrectAppointmentDto,
  CorrectResultDto,
  FeeDto,
  HistoricalRecordDto,
  HistoryQuery,
  ReadinessQuery,
  RecordAttendanceDto,
  RecordResultDto,
  RescheduleWrittenTestDto,
  ScheduleWrittenTestDto,
  toAppointmentInput,
  toCorrectionInput,
  toHistoricalInput,
  toResultInput,
  WrittenTestQueueQuery,
} from './dto/written-test.dto.js';
import {
  toAttemptResponse,
  toQueueResponse,
  toReadinessResponse,
  toWrittenTestOverviewResponse,
} from './written-test.response.js';
import { WrittenTestQueueService } from './written-test-queue.service.js';
import {
  type CommandOutcome,
  WrittenTestsService,
} from './written-tests.service.js';

const VIEW = TenantPermission.WRITTEN_TEST_VIEW;
const MANAGE = TenantPermission.WRITTEN_TEST_MANAGE;
const CORRECT = TenantPermission.WRITTEN_TEST_CORRECT;

/** Written tests of one application (its own branch). */
@Controller('tenant/licence-applications/:id/written-tests')
@TenantAuth()
export class ApplicationWrittenTestsController {
  constructor(private readonly tests: WrittenTestsService) {}

  @Get()
  @RequireTenantPermissions(VIEW)
  async overview(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: HistoryQuery,
  ) {
    const page = { page: query.page, pageSize: query.pageSize };
    return toWrittenTestOverviewResponse(
      actor,
      await this.tests.overview(actor, id, page),
      page,
    );
  }

  /** Blockers and warnings for a proposed exam date (never "eligible"). */
  @Get('readiness')
  @RequireTenantPermissions(MANAGE)
  async readiness(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: ReadinessQuery,
  ) {
    const at = calendarDate(query.date);
    return toReadinessResponse(at, await this.tests.readinessAt(actor, id, at));
  }

  @Post()
  @RequireTenantPermissions(MANAGE)
  async schedule(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ScheduleWrittenTestDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    const outcome = await this.tests.schedule(
      actor,
      id,
      body.requestId,
      { ...body, ...toAppointmentInput(body) },
      meta,
    );
    return this.result(actor, outcome);
  }

  /** An exam that took place but was never scheduled here (managers). */
  @Post('historical-record')
  @RequireTenantPermissions(CORRECT)
  async historical(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: HistoricalRecordDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return this.result(
      actor,
      await this.tests.recordHistorical(
        actor,
        id,
        toHistoricalInput(body),
        meta,
      ),
    );
  }

  private async result(
    actor: AuthenticatedTenantUser,
    outcome: CommandOutcome,
  ) {
    return commandResponse(actor, this.tests, outcome);
  }
}

/** The branch workspace and commands by appointment id. */
@Controller('tenant/written-tests')
@TenantAuth()
export class WrittenTestsController {
  constructor(
    private readonly tests: WrittenTestsService,
    private readonly queue: WrittenTestQueueService,
  ) {}

  @Get()
  @BranchScoped()
  @RequireTenantPermissions(VIEW)
  async list(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @CurrentBranch() branch: WorkingBranch,
    @Query() query: WrittenTestQueueQuery,
  ) {
    return toQueueResponse(
      actor,
      await this.queue.list(actor, branch, {
        queue: query.queue,
        search: query.search,
        from: calendarDate(query.from),
        to: calendarDate(query.to),
        page: query.page,
        pageSize: query.pageSize,
      }),
      { page: query.page, pageSize: query.pageSize },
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
  @RequireTenantPermissions(MANAGE)
  async reschedule(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('attemptId', ParseUUIDPipe) attemptId: string,
    @Body() body: RescheduleWrittenTestDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return commandResponse(
      actor,
      this.tests,
      await this.tests.reschedule(
        actor,
        attemptId,
        body.requestId,
        body.reason,
        { ...body, ...toAppointmentInput(body) },
        meta,
      ),
    );
  }

  @Post(':attemptId/cancel')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(MANAGE)
  async cancel(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('attemptId', ParseUUIDPipe) attemptId: string,
    @Body() body: CancelWrittenTestDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return commandResponse(
      actor,
      this.tests,
      await this.tests.cancel(actor, attemptId, body.reason, meta),
    );
  }

  @Post(':attemptId/correct-appointment')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(MANAGE)
  async correctAppointment(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('attemptId', ParseUUIDPipe) attemptId: string,
    @Body() body: CorrectAppointmentDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return commandResponse(
      actor,
      this.tests,
      await this.tests.correctAppointment(
        actor,
        attemptId,
        body.expectedVersion,
        body.reason,
        {
          scheduledDate: calendarDate(body.scheduledDate),
          scheduledTime: body.scheduledTime,
          location: body.location,
          language: body.language,
          method: body.method,
          examReference: body.examReference,
          notes: body.notes,
          acknowledgedWarningCodes: body.acknowledgedWarningCodes,
          expectedReadinessFingerprint: body.expectedReadinessFingerprint,
        },
        meta,
      ),
    );
  }

  @Post(':attemptId/record-attendance')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(MANAGE)
  async recordAttendance(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('attemptId', ParseUUIDPipe) attemptId: string,
    @Body() body: RecordAttendanceDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return commandResponse(
      actor,
      this.tests,
      await this.tests.recordAttendance(
        actor,
        attemptId,
        body.status === 'ATTENDED'
          ? {
              status: 'ATTENDED',
              actualExamDate: calendarDate(body.actualExamDate!),
            }
          : { status: 'ABSENT', notes: body.notes },
        meta,
      ),
    );
  }

  @Post(':attemptId/record-result')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(MANAGE)
  async recordResult(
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

  @Post(':attemptId/correct-result')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(CORRECT)
  async correctResult(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('attemptId', ParseUUIDPipe) attemptId: string,
    @Body() body: CorrectResultDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return commandResponse(
      actor,
      this.tests,
      await this.tests.correctResult(
        actor,
        attemptId,
        toCorrectionInput(body),
        meta,
      ),
    );
  }
}

/** Every command returns its outcome flags and the application's overview. */
async function commandResponse(
  actor: AuthenticatedTenantUser,
  tests: WrittenTestsService,
  outcome: CommandOutcome,
) {
  const page = { page: 1, pageSize: 20 };
  return {
    attemptId: outcome.attemptId,
    financialReviewRequired: outcome.financialReviewRequired ?? false,
    theoryTraining: outcome.theoryTraining ?? null,
    writtenTests: toWrittenTestOverviewResponse(
      actor,
      await tests.overview(actor, outcome.applicationId, page),
      page,
    ),
  };
}
