import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  ReqMeta,
  type RequestMeta,
} from '../../../common/http/request-meta.js';
import {
  CurrentTenantUser,
  RequireTenantPermissions,
  TenantAuth,
} from '../../auth/common/decorators.js';
import type { AuthenticatedTenantUser } from '../../auth/interfaces/authenticated-tenant-user.js';
import { TenantPermission as P } from '../../permissions/tenant-permission.js';
import { toVehicleResponse } from '../interfaces/vehicle.response.js';
import {
  CreateMaintenanceDto,
  ListMaintenanceQuery,
  UpdateMaintenanceDto,
} from './dto/maintenance.dto.js';
import { toMaintenanceRecordResponse } from './interfaces/maintenance.response.js';
import { VehicleMaintenanceService } from './vehicle-maintenance.service.js';

/** Maintenance history of a vehicle (day-to-day work: every role). */
@Controller('tenant/vehicles/:vehicleId/maintenance')
@TenantAuth()
export class VehicleMaintenanceController {
  constructor(private readonly maintenance: VehicleMaintenanceService) {}

  /** Newest first. */
  @Get()
  @RequireTenantPermissions(P.VEHICLES_VIEW)
  async list(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('vehicleId', ParseUUIDPipe) vehicleId: string,
    @Query() query: ListMaintenanceQuery,
  ) {
    const { items, total } = await this.maintenance.list(
      actor,
      vehicleId,
      { maintenanceType: query.type },
      { page: query.page, pageSize: query.pageSize },
    );
    return {
      items: items.map(toMaintenanceRecordResponse),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  /** Records completed maintenance; returns the record and the vehicle. */
  @Post()
  @RequireTenantPermissions(P.VEHICLES_OPERATE)
  async record(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('vehicleId', ParseUUIDPipe) vehicleId: string,
    @Body() body: CreateMaintenanceDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    const result = await this.maintenance.record(actor, vehicleId, body, meta);
    return {
      record: toMaintenanceRecordResponse(result.record),
      vehicle: toVehicleResponse(result.vehicle),
      odometerRecorded: result.odometerRecorded,
    };
  }

  @Patch(':recordId')
  @RequireTenantPermissions(P.VEHICLES_OPERATE)
  async update(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('vehicleId', ParseUUIDPipe) vehicleId: string,
    @Param('recordId', ParseUUIDPipe) recordId: string,
    @Body() body: UpdateMaintenanceDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    const result = await this.maintenance.update(
      actor,
      vehicleId,
      recordId,
      body,
      meta,
    );
    return {
      record: toMaintenanceRecordResponse(result.record),
      vehicle: toVehicleResponse(result.vehicle),
    };
  }
}
