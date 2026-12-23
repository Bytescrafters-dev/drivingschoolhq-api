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
import { ReasonDto } from './dto/practical-participant.dto.js';
import {
  AcceptSessionDto,
  CreatePracticalSessionDto,
  EligibleResourcesQuery,
  ListPracticalSessionsQuery,
  MyPracticalSessionsQuery,
  SetInstructorDto,
  SetVehicleDto,
  TurnDownSessionDto,
  UpdatePracticalSessionDto,
} from './dto/practical-session.dto.js';
import { PracticalApplicationsService } from './practical-applications.service.js';
import { PracticalSessionsService } from './practical-sessions.service.js';
import {
  toFollowUpsResponse,
  toSessionDetailResponse,
  toSessionListResponse,
} from './practical-training.response.js';

const VIEW = TenantPermission.PRACTICAL_TRAINING_VIEW;
const MANAGE = TenantPermission.PRACTICAL_TRAINING_MANAGE;
const TRAIN = TenantPermission.PRACTICAL_TRAINING_TRAIN;

/**
 * Practical training sessions: schedule, vehicle, instructor offer and
 * answer. Lists, creation and lookups use X-Branch-Id; routes by session id
 * use the session's own branch. TRAIN only opens the route: the services
 * then require the session's own instructor.
 */
@Controller('tenant/practical-training')
@TenantAuth()
export class PracticalSessionsController {
  constructor(
    private readonly sessions: PracticalSessionsService,
    private readonly applications: PracticalApplicationsService,
  ) {}

  @Get('sessions')
  @BranchScoped()
  @RequireTenantPermissions(VIEW)
  async list(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @CurrentBranch() branch: WorkingBranch,
    @Query() query: ListPracticalSessionsQuery,
  ) {
    const page = { page: query.page, pageSize: query.pageSize };
    return toSessionListResponse(
      await this.sessions.list(
        actor,
        branch,
        {
          from: query.from ? new Date(query.from) : undefined,
          to: query.to ? new Date(query.to) : undefined,
          statuses: query.status ? [query.status] : undefined,
          vehicleClassCode: query.vehicleClassCode,
          vehicleId: query.vehicleId,
          instructorProfileId: query.instructorProfileId,
          assignment: query.assignment,
          overdue:
            query.overdue === undefined ? undefined : query.overdue === 'true',
          bookable: query.bookable === 'true',
        },
        page,
      ),
      page,
    );
  }

  @Post('sessions')
  @BranchScoped()
  @RequireTenantPermissions(MANAGE)
  async create(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @CurrentBranch() branch: WorkingBranch,
    @Body() body: CreatePracticalSessionDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    const id = await this.sessions.create(
      actor,
      branch,
      {
        ...body,
        scheduledStartAt: new Date(body.scheduledStartAt),
        scheduledEndAt: new Date(body.scheduledEndAt),
      },
      meta,
    );
    return this.detail(actor, id);
  }

  @Get('eligible-vehicles')
  @BranchScoped()
  @RequireTenantPermissions(MANAGE)
  async eligibleVehicles(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @CurrentBranch() branch: WorkingBranch,
    @Query() query: EligibleResourcesQuery,
  ) {
    const items = await this.sessions.eligibleVehicles(
      actor,
      branch,
      toResourceQuery(query),
    );
    return {
      items: items.map(({ vehicle: v, blocker }) => ({
        id: v.id,
        registrationNumber: v.registrationNumber,
        make: v.make,
        model: v.model,
        transmission: v.transmission,
        hasDualControls: v.hasDualControls,
        isOwnVehicle: v.homeBranchId === branch.id,
        eligible: blocker === null,
        blocker,
      })),
    };
  }

  @Get('eligible-instructors')
  @BranchScoped()
  @RequireTenantPermissions(MANAGE)
  async eligibleInstructors(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @CurrentBranch() branch: WorkingBranch,
    @Query() query: EligibleResourcesQuery,
  ) {
    const items = await this.sessions.eligibleInstructors(
      actor,
      branch,
      toResourceQuery(query),
    );
    return {
      items: items.map((i) => ({
        instructorProfileId: i.instructorProfileId,
        fullName: i.person.fullName,
        tenantUserId: i.person.id,
        eligible: i.blocker === null,
        blocker: i.blocker,
        warnings: i.warnings.map(({ code, message, details }) => ({
          code,
          message,
          ...details,
        })),
      })),
    };
  }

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

  /** Sessions currently assigned to the signed-in user. */
  @Get('my-sessions')
  @RequireTenantPermissions(TRAIN)
  async mySessions(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Query() query: MyPracticalSessionsQuery,
  ) {
    const page = { page: query.page, pageSize: query.pageSize };
    return toSessionListResponse(
      await this.sessions.mySessions(actor, query.scope, page),
      page,
    );
  }

  /** Administrative view, or the assigned instructor's own session. */
  @Get('sessions/:id')
  @RequireTenantPermissions(TRAIN)
  async get(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.detail(actor, id);
  }

  @Patch('sessions/:id')
  @RequireTenantPermissions(MANAGE)
  async update(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdatePracticalSessionDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    const { scheduledStartAt, scheduledEndAt, ...rest } = body;
    await this.sessions.update(
      actor,
      id,
      {
        ...rest,
        ...(scheduledStartAt
          ? { scheduledStartAt: new Date(scheduledStartAt) }
          : {}),
        ...(scheduledEndAt ? { scheduledEndAt: new Date(scheduledEndAt) } : {}),
      },
      meta,
    );
    return this.detail(actor, id);
  }

  @Put('sessions/:id/vehicle')
  @RequireTenantPermissions(MANAGE)
  async setVehicle(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: SetVehicleDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    await this.sessions.setVehicle(actor, id, body.vehicleId, body, meta);
    return this.detail(actor, id);
  }

  @Put('sessions/:id/instructor')
  @RequireTenantPermissions(MANAGE)
  async setInstructor(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: SetInstructorDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    await this.sessions.setInstructor(
      actor,
      id,
      body.instructorProfileId,
      body,
      meta,
    );
    return this.detail(actor, id);
  }

  @Post('sessions/:id/cancel')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(MANAGE)
  async cancel(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ReasonDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    await this.sessions.cancel(actor, id, body.reason, meta);
    return this.detail(actor, id);
  }

  /** Only the assigned instructor answers, whatever anyone's role. */
  @Post('sessions/:id/accept')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(TRAIN)
  async accept(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: AcceptSessionDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    await this.sessions.accept(
      actor,
      id,
      body.revision,
      body.acknowledgement,
      meta,
    );
    return this.detail(actor, id);
  }

  @Post('sessions/:id/decline')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(TRAIN)
  async decline(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: TurnDownSessionDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    await this.sessions.turnDown(
      actor,
      id,
      body.revision,
      'DECLINED',
      body.reason,
      meta,
    );
    return this.detail(actor, id);
  }

  @Post('sessions/:id/withdraw-acceptance')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(TRAIN)
  async withdraw(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: TurnDownSessionDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    await this.sessions.turnDown(
      actor,
      id,
      body.revision,
      'WITHDRAWN',
      body.reason,
      meta,
    );
    return this.detail(actor, id);
  }

  private async detail(actor: AuthenticatedTenantUser, id: string) {
    return toSessionDetailResponse(
      actor,
      await this.sessions.detail(actor, id),
    );
  }
}

function toResourceQuery(query: EligibleResourcesQuery) {
  return {
    vehicleClassCode: query.vehicleClassCode,
    period: {
      startsAt: new Date(query.startAt),
      endsAt: new Date(query.endAt),
    },
    sessionId: query.sessionId,
  };
}
