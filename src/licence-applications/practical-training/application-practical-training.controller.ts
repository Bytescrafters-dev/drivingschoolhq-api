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
  PracticalPageQuery,
  ReasonDto,
  ScheduleClassDto,
} from './dto/practical-participant.dto.js';
import { PracticalApplicationsService } from './practical-applications.service.js';
import { PracticalBookingsService } from './practical-bookings.service.js';
import {
  toApplicationPracticalResponse,
  toHistoryResponse,
  toSessionResponse,
} from './practical-training.response.js';

/** Practical training of one application, per requested class. */
@Controller('tenant/licence-applications/:id')
@TenantAuth()
export class ApplicationPracticalTrainingController {
  constructor(
    private readonly practical: PracticalApplicationsService,
    private readonly bookings: PracticalBookingsService,
  ) {}

  @Get('practical-training')
  @RequireTenantPermissions(TenantPermission.PRACTICAL_TRAINING_VIEW)
  async overview(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return toApplicationPracticalResponse(
      actor,
      await this.practical.overview(actor, id),
    );
  }

  /** Bookings of every class, earlier cycles and withdrawn classes included. */
  @Get('practical-training/history')
  @RequireTenantPermissions(TenantPermission.PRACTICAL_TRAINING_VIEW)
  async history(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: PracticalPageQuery,
  ) {
    return toHistoryResponse(
      await this.practical.history(actor, id, null, query),
      query,
    );
  }

  @Get('vehicle-classes/:classId/practical-training/history')
  @RequireTenantPermissions(TenantPermission.PRACTICAL_TRAINING_VIEW)
  async classHistory(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('classId', ParseUUIDPipe) classId: string,
    @Query() query: PracticalPageQuery,
  ) {
    return toHistoryResponse(
      await this.practical.history(actor, id, classId, query),
      query,
    );
  }

  /** Open sessions of the application's branch for this class. */
  @Get('vehicle-classes/:classId/practical-training/available-sessions')
  @RequireTenantPermissions(TenantPermission.PRACTICAL_TRAINING_MANAGE)
  async availableSessions(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('classId', ParseUUIDPipe) classId: string,
  ) {
    const { items, hasMore, now } = await this.bookings.availableSessions(
      actor,
      id,
      classId,
    );
    return {
      items: items.map((i) => ({
        ...toSessionResponse({ ...i, resourceBlocker: null }, now),
        alreadyBooked: i.alreadyBooked,
        overlapsOtherTraining: i.overlapsOtherTraining,
      })),
      /** Only the soonest 100 are looked at. */
      hasMore,
    };
  }

  @Post('vehicle-classes/:classId/practical-training/schedule')
  @RequireTenantPermissions(TenantPermission.PRACTICAL_TRAINING_MANAGE)
  async schedule(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('classId', ParseUUIDPipe) classId: string,
    @Body() body: ScheduleClassDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    await this.bookings.enrol(
      actor,
      body.sessionId,
      {
        requestId: body.requestId,
        applicationId: id,
        applicationVehicleClassId: classId,
        acknowledgement: body.acknowledgement,
      },
      meta,
    );
    return this.overview(actor, id);
  }

  @Post('vehicle-classes/:classId/practical-training/reopen')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(TenantPermission.PRACTICAL_TRAINING_CORRECT)
  async reopen(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('classId', ParseUUIDPipe) classId: string,
    @Body() body: ReasonDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    await this.practical.reopen(actor, id, classId, body.reason, meta);
    return this.overview(actor, id);
  }
}
