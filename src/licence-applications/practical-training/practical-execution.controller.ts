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
import { TenantPermission } from '../../tenant/permissions/tenant-permission.js';
import { toApplicationSummaryResponse } from '../applications/licence-application.response.js';
import {
  CompletePracticalSessionDto,
  CorrectPracticalAttendanceDto,
  CorrectPracticalOutcomeDto,
  CorrectTurnDto,
  EndTurnDto,
  EnrolPracticalParticipantDto,
  EnrolPracticalParticipantsDto,
  PracticalApplicationsQuery,
  PracticalScanDto,
  PracticalWalkInDto,
  ReasonDto,
  RecordPracticalAttendanceDto,
  RecordPracticalOutcomeDto,
  ReschedulePracticalParticipantDto,
  StartPracticalSessionDto,
  StartTurnDto,
} from './dto/practical-participant.dto.js';
import { PracticalAttendanceService } from './practical-attendance.service.js';
import { PracticalBookingsService } from './practical-bookings.service.js';
import { PracticalDrivingService } from './practical-driving.service.js';
import { PracticalExecutionService } from './practical-execution.service.js';
import { PracticalSessionAccess } from './practical-session-access.service.js';
import { PracticalSessionsService } from './practical-sessions.service.js';
import {
  toReadinessResponse,
  toSessionDetailResponse,
} from './practical-training.response.js';

const TRAIN = TenantPermission.PRACTICAL_TRAINING_TRAIN;
const CORRECT = TenantPermission.PRACTICAL_TRAINING_CORRECT;

/**
 * Running a practical session: bookings, start/complete, attendance, QR,
 * driving turns and assessments. TRAIN only opens the route; the services
 * require the accepted instructor, or for bookings and attendance staff
 * with that permission. Nested ids must belong to each other. Writes return
 * the session detail.
 */
@Controller('tenant/practical-training')
@TenantAuth()
export class PracticalExecutionController {
  constructor(
    private readonly access: PracticalSessionAccess,
    private readonly sessions: PracticalSessionsService,
    private readonly bookings: PracticalBookingsService,
    private readonly execution: PracticalExecutionService,
    private readonly attendance: PracticalAttendanceService,
    private readonly driving: PracticalDrivingService,
  ) {}

  @Get('sessions/:id/eligible-applications')
  @RequireTenantPermissions(TRAIN)
  async eligibleApplications(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: PracticalApplicationsQuery,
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
          applicant: { nameWithInitials: a.applicant.nameWithInitials },
        };
      }),
      total,
      ...page,
    };
  }

  /** Live driving readiness of the people booked (evaluated per person). */
  @Get('sessions/:id/readiness')
  @RequireTenantPermissions(TRAIN)
  async readiness(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    const items = await this.attendance.rosterReadiness(actor, id);
    return {
      items: items.map((i) => ({
        participantId: i.participantId,
        drivingReadiness: toReadinessResponse(i.readiness),
      })),
    };
  }

  @Post('sessions/:id/participants')
  @RequireTenantPermissions(TRAIN)
  async enrol(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: EnrolPracticalParticipantDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    await this.bookings.enrol(actor, id, body, meta);
    return this.detail(actor, id);
  }

  @Post('sessions/:id/participants/bulk')
  @RequireTenantPermissions(TRAIN)
  async enrolMany(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: EnrolPracticalParticipantsDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    await this.bookings.enrolMany(
      actor,
      id,
      body.applicationIds,
      body.acknowledgement,
      meta,
    );
    return this.detail(actor, id);
  }

  @Post('sessions/:id/walk-in')
  @RequireTenantPermissions(TRAIN)
  async walkIn(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: PracticalWalkInDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    await this.attendance.walkIn(actor, id, body, meta);
    return this.detail(actor, id);
  }

  @Post('sessions/:id/participants/:pid/cancel')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(TRAIN)
  async cancel(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('pid', ParseUUIDPipe) pid: string,
    @Body() body: ReasonDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    await this.belongs(actor, id, pid);
    await this.bookings.cancel(actor, pid, body.reason, meta);
    return this.detail(actor, id);
  }

  @Post('sessions/:id/participants/:pid/reschedule')
  @RequireTenantPermissions(TRAIN)
  async reschedule(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('pid', ParseUUIDPipe) pid: string,
    @Body() body: ReschedulePracticalParticipantDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    await this.belongs(actor, id, pid);
    await this.bookings.reschedule(
      actor,
      pid,
      body.targetSessionId,
      body.reason,
      body.acknowledgement,
      meta,
    );
    return this.detail(actor, body.targetSessionId);
  }

  @Post('sessions/:id/start')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(TRAIN)
  async start(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: StartPracticalSessionDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    await this.execution.start(actor, id, body, meta);
    return this.detail(actor, id);
  }

  @Post('sessions/:id/complete')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(TRAIN)
  async complete(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CompletePracticalSessionDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    await this.execution.complete(actor, id, body, meta);
    return this.detail(actor, id);
  }

  @Post('sessions/:id/attendance/bulk')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(TRAIN)
  async recordAttendance(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: RecordPracticalAttendanceDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    await this.attendance.record(
      actor,
      id,
      body.participantIds,
      body.status,
      body.absenceNotes ?? null,
      meta,
    );
    return this.detail(actor, id);
  }

  @Post('sessions/:id/participants/:pid/no-driving')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(TRAIN)
  async noDriving(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('pid', ParseUUIDPipe) pid: string,
    @Body() body: ReasonDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    await this.belongs(actor, id, pid);
    await this.attendance.recordNoDriving(actor, pid, body.reason, meta);
    return this.detail(actor, id);
  }

  @Post('sessions/:id/participants/:pid/turns')
  @RequireTenantPermissions(TRAIN)
  async startTurn(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('pid', ParseUUIDPipe) pid: string,
    @Body() body: StartTurnDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    await this.belongs(actor, id, pid);
    await this.driving.startTurn(actor, pid, body, meta);
    return this.detail(actor, id);
  }

  @Post('sessions/:id/participants/:pid/turns/:tid/end')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(TRAIN)
  async endTurn(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('pid', ParseUUIDPipe) pid: string,
    @Param('tid', ParseUUIDPipe) tid: string,
    @Body() body: EndTurnDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    await this.belongs(actor, id, pid, tid);
    await this.driving.endTurn(actor, tid, body.notes ?? null, meta);
    return this.detail(actor, id);
  }

  @Post('sessions/:id/participants/:pid/turns/:tid/correct')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(CORRECT)
  async correctTurn(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('pid', ParseUUIDPipe) pid: string,
    @Param('tid', ParseUUIDPipe) tid: string,
    @Body() body: CorrectTurnDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    await this.belongs(actor, id, pid, tid);
    await this.driving.correctTurn(
      actor,
      tid,
      { startedAt: new Date(body.startedAt), endedAt: new Date(body.endedAt) },
      body.reason,
      meta,
    );
    return this.detail(actor, id);
  }

  @Post('sessions/:id/participants/:pid/outcome')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(TRAIN)
  async outcome(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('pid', ParseUUIDPipe) pid: string,
    @Body() body: RecordPracticalOutcomeDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    await this.belongs(actor, id, pid);
    await this.driving.recordOutcome(
      actor,
      pid,
      body.outcome,
      body.feedback,
      meta,
    );
    return this.detail(actor, id);
  }

  @Post('sessions/:id/participants/:pid/correct-outcome')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(CORRECT)
  async correctOutcome(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('pid', ParseUUIDPipe) pid: string,
    @Body() body: CorrectPracticalOutcomeDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    await this.belongs(actor, id, pid);
    await this.driving.correctOutcome(
      actor,
      pid,
      body.outcome,
      body.feedback,
      body.reason,
      meta,
    );
    return this.detail(actor, id);
  }

  @Post('sessions/:id/participants/:pid/correct-attendance')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(CORRECT)
  async correctAttendance(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('pid', ParseUUIDPipe) pid: string,
    @Body() body: CorrectPracticalAttendanceDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    await this.belongs(actor, id, pid);
    await this.attendance.correct(actor, pid, body.status, body.reason, meta);
    return this.detail(actor, id);
  }

  @Post('sessions/:id/scan')
  @UseGuards(TenantUserThrottlerGuard)
  @Throttle({ default: { limit: 120, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(TRAIN)
  async scan(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: PracticalScanDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    const o = await this.attendance.scan(
      actor,
      id,
      body.code,
      body.checkIn ?? false,
      meta,
    );
    return {
      result: o.result,
      participant: o.participant && {
        id: o.participant.id,
        attendanceStatus: o.participant.attendanceStatus,
        attendedAt: o.participant.attendedAt,
      },
      application: {
        id: o.application.id,
        applicationNumber: o.application.applicationNumber,
        status: o.application.status,
        nameWithInitials: o.application.applicant.nameWithInitials,
        vehicleClasses: o.application.vehicleClasses,
      },
      photo: o.photo,
      drivingReadiness: toReadinessResponse(o.readiness),
      canWalkIn: o.canWalkIn,
      walkInBlocker: o.walkInBlocker,
    };
  }

  /** The nested ids belong together (404 otherwise). */
  private belongs(
    actor: AuthenticatedTenantUser,
    sessionId: string,
    participantId: string,
    turnId?: string,
  ): Promise<void> {
    return this.access.assertNested(actor, sessionId, participantId, turnId);
  }

  private async detail(actor: AuthenticatedTenantUser, id: string) {
    return toSessionDetailResponse(
      actor,
      await this.sessions.detail(actor, id),
    );
  }
}
