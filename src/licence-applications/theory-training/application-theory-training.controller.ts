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
  ReasonDto,
  ScheduleApplicationDto,
  TheoryHistoryQuery,
} from './dto/theory-participant.dto.js';
import { TheoryApplicationsService } from './theory-applications.service.js';
import { TheoryBookingsService } from './theory-bookings.service.js';
import {
  toApplicationTheoryResponse,
  toSessionResponse,
} from './theory-training.response.js';

/** Written test training of one application (its own branch). */
@Controller('tenant/licence-applications/:id/theory-training')
@TenantAuth()
export class ApplicationTheoryTrainingController {
  constructor(
    private readonly theory: TheoryApplicationsService,
    private readonly bookings: TheoryBookingsService,
  ) {}

  @Get()
  @RequireTenantPermissions(TenantPermission.THEORY_TRAINING_VIEW)
  async overview(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: TheoryHistoryQuery,
  ) {
    const page = { page: query.page, pageSize: query.pageSize };
    return toApplicationTheoryResponse(
      actor,
      await this.theory.overview(actor, id, page),
      page,
    );
  }

  /** Upcoming sessions of the application's branch (schedule dropdown). */
  @Get('available-sessions')
  @RequireTenantPermissions(TenantPermission.THEORY_TRAINING_MANAGE)
  async availableSessions(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    const { items, now } = await this.bookings.availableSessions(actor, id);
    return {
      items: items.map(({ session, counts }) =>
        toSessionResponse(session, counts, now),
      ),
    };
  }

  @Post('schedule')
  @RequireTenantPermissions(TenantPermission.THEORY_TRAINING_MANAGE)
  async schedule(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ScheduleApplicationDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    await this.bookings.enrol(
      actor,
      body.sessionId,
      {
        requestId: body.requestId,
        applicationId: id,
        acknowledgeCapacityExceeded: body.acknowledgeCapacityExceeded,
        acknowledgement: body.acknowledgement,
      },
      meta,
    );
    return this.overview(actor, id, { page: 1, pageSize: 20 });
  }

  @Post('reopen')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(TenantPermission.THEORY_TRAINING_CORRECT)
  async reopen(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ReasonDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    await this.theory.reopen(actor, id, body.reason, meta);
    return this.overview(actor, id, { page: 1, pageSize: 20 });
  }
}
