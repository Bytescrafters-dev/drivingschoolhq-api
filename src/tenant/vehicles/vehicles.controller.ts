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
} from '../auth/common/decorators.js';
import type { AuthenticatedTenantUser } from '../auth/interfaces/authenticated-tenant-user.js';
import { BranchScoped, CurrentBranch } from '../branches/common/decorators.js';
import type { WorkingBranch } from '../branches/interfaces/working-branch.js';
import { TenantPermission as P } from '../permissions/tenant-permission.js';
import { BookingPageQuery } from './availability/dto/booking.dto.js';
import { toVehicleBookingResponse } from './availability/interfaces/vehicle-booking.response.js';
import {
  CorrectOdometerDto,
  CreateVehicleDto,
  ExternalVehicleQuery,
  ListVehiclesQuery,
  PageQuery,
  RecordOdometerDto,
  SetVehicleStatusDto,
  TransferVehicleDto,
  UpdateVehicleDto,
} from './dto/vehicles.dto.js';
import {
  toOdometerReadingResponse,
  toVehicleResponse,
  type VehicleResponse,
} from './interfaces/vehicle.response.js';
import { VehiclesService } from './vehicles.service.js';

/**
 * The school's fleet. Everything follows the vehicle's home branch: actors
 * reach only vehicles of branches they work in (plus vehicles on an open
 * loan to such a branch: viewable, and while handed over their status and
 * odometer can be updated). VIEW/OPERATE: every role;
 * MANAGE (register, retire, reactivate, transfer): owners, admins, branch
 * managers.
 */
@Controller('tenant/vehicles')
@TenantAuth()
export class VehiclesController {
  constructor(private readonly vehicles: VehiclesService) {}

  /** Vehicles of the working branch (X-Branch-Id): its own and borrowed. */
  @Get()
  @BranchScoped()
  @RequireTenantPermissions(P.VEHICLES_VIEW)
  async list(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @CurrentBranch() branch: WorkingBranch,
    @Query() query: ListVehiclesQuery,
  ) {
    const { page, pageSize, ...filter } = query;
    const { items, total, classes } = await this.vehicles.list(
      actor,
      branch,
      filter,
      { page, pageSize },
    );
    return {
      items: items.map(toVehicleResponse),
      total,
      page,
      pageSize,
      /** Classes present in this branch's fleet, for the class filter. */
      classes: classes.map((c) => ({
        code: c.vehicleClass.code,
        name: c.vehicleClass.name,
        count: c.count,
      })),
    };
  }

  /** Registers a vehicle to the working branch (X-Branch-Id). */
  @Post()
  @BranchScoped()
  @RequireTenantPermissions(P.VEHICLES_MANAGE)
  async create(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @CurrentBranch() branch: WorkingBranch,
    @Body() body: CreateVehicleDto,
    @ReqMeta() meta: RequestMeta,
  ): Promise<VehicleResponse> {
    return toVehicleResponse(
      await this.vehicles.create(actor, branch, body, meta),
    );
  }

  /** Outside (rented-in) vehicles matching `search`, for reuse; up to 20. */
  @Get('external')
  @RequireTenantPermissions(P.VEHICLES_VIEW)
  async searchExternal(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Query() query: ExternalVehicleQuery,
  ) {
    const found = await this.vehicles.searchExternal(actor, query.search);
    return {
      items: found.map(({ vehicle, vehicleClass }) => ({
        id: vehicle.id,
        registrationNumber: vehicle.registrationNumber,
        vehicleClass: { code: vehicleClass.code, name: vehicleClass.name },
        make: vehicle.make,
        model: vehicle.model,
        year: vehicle.year,
        transmission: vehicle.transmission,
        hasDualControls: vehicle.hasDualControls,
        currentOdometerKm: vehicle.currentOdometerKm,
      })),
    };
  }

  @Get(':id')
  @RequireTenantPermissions(P.VEHICLES_VIEW)
  async get(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<VehicleResponse> {
    return toVehicleResponse(await this.vehicles.get(actor, id));
  }

  @Patch(':id')
  @RequireTenantPermissions(P.VEHICLES_OPERATE)
  async update(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateVehicleDto,
    @ReqMeta() meta: RequestMeta,
  ): Promise<VehicleResponse> {
    return toVehicleResponse(await this.vehicles.update(actor, id, body, meta));
  }

  @Post(':id/status')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(P.VEHICLES_OPERATE)
  async setStatus(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: SetVehicleStatusDto,
    @ReqMeta() meta: RequestMeta,
  ): Promise<VehicleResponse> {
    return toVehicleResponse(
      await this.vehicles.setStatus(actor, id, body.status, meta),
    );
  }

  @Post(':id/retire')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(P.VEHICLES_MANAGE)
  async retire(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @ReqMeta() meta: RequestMeta,
  ): Promise<VehicleResponse> {
    return toVehicleResponse(await this.vehicles.retire(actor, id, meta));
  }

  @Post(':id/reactivate')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(P.VEHICLES_MANAGE)
  async reactivate(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @ReqMeta() meta: RequestMeta,
  ): Promise<VehicleResponse> {
    return toVehicleResponse(await this.vehicles.reactivate(actor, id, meta));
  }

  /** Permanently moves the vehicle to another branch. */
  @Post(':id/transfer')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(P.VEHICLES_MANAGE)
  async transfer(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: TransferVehicleDto,
    @ReqMeta() meta: RequestMeta,
  ): Promise<VehicleResponse> {
    return toVehicleResponse(
      await this.vehicles.transfer(actor, id, body.branchId, meta),
    );
  }

  @Post(':id/odometer')
  @RequireTenantPermissions(P.VEHICLES_OPERATE)
  async recordOdometer(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: RecordOdometerDto,
    @ReqMeta() meta: RequestMeta,
  ): Promise<VehicleResponse> {
    return toVehicleResponse(
      await this.vehicles.recordOdometer(actor, id, body, meta),
    );
  }

  @Post(':id/odometer/corrections')
  @RequireTenantPermissions(P.VEHICLES_OPERATE)
  async correctOdometer(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CorrectOdometerDto,
    @ReqMeta() meta: RequestMeta,
  ): Promise<VehicleResponse> {
    return toVehicleResponse(
      await this.vehicles.correctOdometer(actor, id, body, meta),
    );
  }

  /** Loans and rentals of the vehicle, newest start first. */
  @Get(':id/bookings')
  @RequireTenantPermissions(P.VEHICLES_VIEW)
  async bookings(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: BookingPageQuery,
  ) {
    const { items, total } = await this.vehicles.bookings(
      actor,
      id,
      { status: query.status },
      { page: query.page, pageSize: query.pageSize },
    );
    return {
      items: items.map(toVehicleBookingResponse),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  /** Odometer history, newest first. */
  @Get(':id/odometer')
  @RequireTenantPermissions(P.VEHICLES_VIEW)
  async odometerHistory(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: PageQuery,
  ) {
    const { items, total } = await this.vehicles.odometerHistory(actor, id, {
      page: query.page,
      pageSize: query.pageSize,
    });
    return {
      items: items.map(toOdometerReadingResponse),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }
}
