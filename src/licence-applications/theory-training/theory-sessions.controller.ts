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
  AssignTrainerDto,
  CancelTheorySessionDto,
  CreateTheorySessionDto,
  ListTheorySessionsQuery,
  MyTheorySessionsQuery,
  toSessionInput,
  toSessionPatch,
  UpdateTheorySessionDto,
} from './dto/theory-session.dto.js';
import {
  toSessionDetailResponse,
  toSessionListResponse,
} from './theory-training.response.js';
import { TheorySessionsService } from './theory-sessions.service.js';

const VIEW = TenantPermission.THEORY_TRAINING_VIEW;
const MANAGE = TenantPermission.THEORY_TRAINING_MANAGE;
const TRAIN = TenantPermission.THEORY_TRAINING_TRAIN;

/**
 * Written test training sessions. Lists, creation and the trainer lookup use
 * X-Branch-Id; routes by session id use the session's own branch.
 */
@Controller('tenant/theory-training')
@TenantAuth()
export class TheorySessionsController {
  constructor(private readonly sessions: TheorySessionsService) {}

  @Get('sessions')
  @BranchScoped()
  @RequireTenantPermissions(VIEW)
  async list(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @CurrentBranch() branch: WorkingBranch,
    @Query() query: ListTheorySessionsQuery,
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
          trainer: query.trainer,
          overdue: flag(query.overdue),
          overCapacity: flag(query.overCapacity),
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
    @Body() body: CreateTheorySessionDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    const id = await this.sessions.create(
      actor,
      branch,
      toSessionInput(body),
      meta,
    );
    return this.detail(actor, id);
  }

  /** Sessions assigned to the signed-in trainer. */
  @Get('my-sessions')
  @RequireTenantPermissions(TRAIN)
  async mySessions(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Query() query: MyTheorySessionsQuery,
  ) {
    const page = { page: query.page, pageSize: query.pageSize };
    return toSessionListResponse(
      await this.sessions.mySessions(actor, query.scope, page),
      page,
    );
  }

  @Get('eligible-trainers')
  @BranchScoped()
  @RequireTenantPermissions(MANAGE)
  async eligibleTrainers(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @CurrentBranch() branch: WorkingBranch,
  ) {
    return { items: await this.sessions.eligibleTrainers(actor, branch) };
  }

  /** Administrative view, or the assigned trainer's own session. */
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
    @Body() body: UpdateTheorySessionDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    await this.sessions.update(actor, id, toSessionPatch(body), meta);
    return this.detail(actor, id);
  }

  @Post('sessions/:id/assign-trainer')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(MANAGE)
  async assignTrainer(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: AssignTrainerDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    await this.sessions.assignTrainer(
      actor,
      id,
      body.trainerTenantUserId,
      body.reason ?? null,
      meta,
      body.acknowledgement,
    );
    return this.detail(actor, id);
  }

  @Post('sessions/:id/cancel')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(MANAGE)
  async cancel(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CancelTheorySessionDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    await this.sessions.cancel(actor, id, body.reason, meta);
    return this.detail(actor, id);
  }

  private async detail(actor: AuthenticatedTenantUser, id: string) {
    return toSessionDetailResponse(
      actor,
      await this.sessions.detail(actor, id),
    );
  }
}

function flag(value: 'true' | 'false' | undefined): boolean | undefined {
  return value === undefined ? undefined : value === 'true';
}
