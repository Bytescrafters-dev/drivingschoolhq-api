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
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ReqMeta, type RequestMeta } from '../../common/http/request-meta.js';
import {
  CurrentTenantUser,
  RequireTenantPermissions,
  TenantAuth,
} from '../../tenant/auth/common/decorators.js';
import { TenantUserThrottlerGuard } from '../../tenant/auth/guards/tenant-user-throttler.guard.js';
import type { AuthenticatedTenantUser } from '../../tenant/auth/interfaces/authenticated-tenant-user.js';
import {
  BranchScoped,
  CurrentBranch,
} from '../../tenant/branches/common/decorators.js';
import type { WorkingBranch } from '../../tenant/branches/interfaces/working-branch.js';
import { TenantPermission } from '../../tenant/permissions/tenant-permission.js';
import { toApplicationSummaryResponse } from '../applications/licence-application.response.js';
import {
  BulkAttendanceDto,
  CompleteSessionDto,
  CorrectAttendanceDto,
  CorrectOutcomeDto,
  EligibleApplicationsQuery,
  EnrolParticipantDto,
  EnrolParticipantsDto,
  ReasonDto,
  RecordAttendanceDto,
  RecordOutcomeDto,
  RescheduleParticipantDto,
  ScanAttendanceDto,
  WalkInDto,
} from './dto/theory-participant.dto.js';
import { TheoryApplicationsService } from './theory-applications.service.js';
import { TheoryBookingsService } from './theory-bookings.service.js';
import { TheoryClassroomService } from './theory-classroom.service.js';
import { TheorySessionsService } from './theory-sessions.service.js';
import {
  toFollowUpsResponse,
  toParticipantResponse,
  toSessionDetailResponse,
} from './theory-training.response.js';

const VIEW = TenantPermission.THEORY_TRAINING_VIEW;
const MANAGE = TenantPermission.THEORY_TRAINING_MANAGE;
const TRAIN = TenantPermission.THEORY_TRAINING_TRAIN;
const CORRECT = TenantPermission.THEORY_TRAINING_CORRECT;

/**
 * Bookings, the classroom (start, attendance, QR, walk-ins, complete),
 * outcomes, corrections and follow-ups. Session-level writes return the
 * session detail; booking-level writes return the booking.
 */
@Controller('tenant/theory-training')
@TenantAuth()
export class TheoryClassroomController {
  constructor(
    private readonly sessions: TheorySessionsService,
    private readonly bookings: TheoryBookingsService,
    private readonly classroom: TheoryClassroomService,
    private readonly applications: TheoryApplicationsService,
  ) {}

  @Get('follow-ups')
  @BranchScoped()
  @RequireTenantPermissions(VIEW)
  async followUps(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @CurrentBranch() branch: WorkingBranch,
  ) {
    return toFollowUpsResponse(
      await this.applications.followUps(actor, branch),
    );
  }

  @Get('sessions/:id/eligible-applications')
  @RequireTenantPermissions(MANAGE)
  async eligibleApplications(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: EligibleApplicationsQuery,
  ) {
    const page = { page: query.page, pageSize: query.pageSize };
    const { items, total } = await this.bookings.eligibleApplications(
      actor,
      id,
      query.search,
      page,
    );
    return {
      // Selection data only: number, name, type, status.
      items: items.map((a) => {
        const s = toApplicationSummaryResponse(a);
        return {
          id: s.id,
          applicationNumber: s.applicationNumber,
          status: s.status,
          applicationType: s.applicationType,
          customer: s.customer,
          applicant: { nameWithInitials: a.applicant.nameWithInitials },
        };
      }),
      total,
      ...page,
    };
  }

  @Post('sessions/:id/participants')
  @RequireTenantPermissions(MANAGE)
  async enrol(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: EnrolParticipantDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    await this.bookings.enrol(actor, id, body, meta);
    return this.detail(actor, id);
  }

  @Post('sessions/:id/participants/bulk')
  @RequireTenantPermissions(MANAGE)
  async enrolMany(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: EnrolParticipantsDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    await this.bookings.enrolMany(
      actor,
      id,
      body.applicationIds,
      body.acknowledgeCapacityExceeded ?? false,
      meta,
      body.acknowledgement,
    );
    return this.detail(actor, id);
  }

  @Post('participants/:pid/cancel')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(MANAGE)
  async cancel(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('pid', ParseUUIDPipe) pid: string,
    @Body() body: ReasonDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return toParticipantResponse(
      await this.bookings.cancel(actor, pid, body.reason, meta),
    );
  }

  @Post('participants/:pid/reschedule')
  @RequireTenantPermissions(MANAGE)
  async reschedule(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('pid', ParseUUIDPipe) pid: string,
    @Body() body: RescheduleParticipantDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    await this.bookings.reschedule(
      actor,
      pid,
      body.targetSessionId,
      body.reason,
      body.acknowledgeCapacityExceeded ?? false,
      meta,
      body.acknowledgement,
    );
    return this.detail(actor, body.targetSessionId);
  }

  /** Only the assigned trainer. */
  @Post('sessions/:id/start')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(TRAIN)
  async start(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @ReqMeta() meta: RequestMeta,
  ) {
    await this.classroom.start(actor, id, meta);
    return this.detail(actor, id);
  }

  /** Only the assigned trainer. */
  @Post('sessions/:id/complete')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(TRAIN)
  async complete(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CompleteSessionDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    await this.classroom.complete(
      actor,
      id,
      body.markRemainingAbsent ?? false,
      meta,
    );
    return this.detail(actor, id);
  }

  /** QR check-in (identification + attendance; never enrols). */
  @Post('sessions/:id/scan')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(TRAIN)
  @UseGuards(TenantUserThrottlerGuard)
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  async scan(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ScanAttendanceDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    const outcome = await this.classroom.scan(actor, id, body.code, meta);
    return {
      result: outcome.result,
      participant: outcome.participant
        ? toParticipantResponse(outcome.participant)
        : null,
      application: {
        id: outcome.application.id,
        applicationNumber: outcome.application.applicationNumber,
        status: outcome.application.status,
        nameWithInitials: outcome.application.applicant.nameWithInitials,
      },
      photo: outcome.photo,
      canWalkIn: outcome.canWalkIn,
      walkInBlocker: outcome.walkInBlocker,
    };
  }

  @Post('sessions/:id/walk-in')
  @RequireTenantPermissions(MANAGE)
  async walkIn(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: WalkInDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    await this.classroom.walkIn(actor, id, body, meta);
    return this.detail(actor, id);
  }

  @Post('sessions/:id/attendance/bulk')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(TRAIN)
  async bulkAttendance(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: BulkAttendanceDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    await this.classroom.recordAttendanceMany(
      actor,
      id,
      body.participantIds,
      body.status,
      meta,
    );
    return this.detail(actor, id);
  }

  @Post('participants/:pid/attendance')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(TRAIN)
  async attendance(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('pid', ParseUUIDPipe) pid: string,
    @Body() body: RecordAttendanceDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return toParticipantResponse(
      await this.classroom.recordAttendance(
        actor,
        pid,
        body.status,
        body.absenceNotes ?? null,
        meta,
      ),
    );
  }

  @Post('participants/:pid/outcome')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(TRAIN)
  async outcome(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('pid', ParseUUIDPipe) pid: string,
    @Body() body: RecordOutcomeDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return toParticipantResponse(
      await this.classroom.recordOutcome(
        actor,
        pid,
        body.outcome,
        body.feedback,
        meta,
      ),
    );
  }

  @Post('participants/:pid/correct-attendance')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(CORRECT)
  async correctAttendance(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('pid', ParseUUIDPipe) pid: string,
    @Body() body: CorrectAttendanceDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return toParticipantResponse(
      await this.classroom.correctAttendance(
        actor,
        pid,
        body.status,
        body.reason,
        meta,
      ),
    );
  }

  @Post('participants/:pid/correct-outcome')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(CORRECT)
  async correctOutcome(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('pid', ParseUUIDPipe) pid: string,
    @Body() body: CorrectOutcomeDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return toParticipantResponse(
      await this.classroom.correctOutcome(
        actor,
        pid,
        body.outcome,
        body.feedback,
        body.reason,
        meta,
      ),
    );
  }

  private async detail(actor: AuthenticatedTenantUser, id: string) {
    return toSessionDetailResponse(
      actor,
      await this.sessions.detail(actor, id),
    );
  }
}
