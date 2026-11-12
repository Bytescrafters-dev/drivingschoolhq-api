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
import {
  BranchScoped,
  CurrentBranch,
} from '../../branches/common/decorators.js';
import type { WorkingBranch } from '../../branches/interfaces/working-branch.js';
import { TenantPermission as P } from '../../permissions/tenant-permission.js';
import {
  BookingEventDto,
  BookingPageQuery,
  CancelBookingDto,
} from '../availability/dto/booking.dto.js';
import {
  BookRentalOutDto,
  ReturnRentalOutDto,
  UpdateRentalOutDto,
} from './dto/vehicle-rentals-out.dto.js';
import {
  toVehicleRentalOutResponse,
  type VehicleRentalOutResponse,
} from './interfaces/vehicle-rental-out.response.js';
import { VehicleRentalsOutService } from './vehicle-rentals-out.service.js';

/**
 * Renting the school's own vehicles to outside parties, from the vehicle's
 * home branch: booking, edits and cancellation need VEHICLES_MANAGE;
 * handover and return VEHICLES_OPERATE.
 */
@Controller('tenant')
@TenantAuth()
export class VehicleRentalsOutController {
  constructor(private readonly rentals: VehicleRentalsOutService) {}

  @Post('vehicles/:vehicleId/rentals-out')
  @RequireTenantPermissions(P.VEHICLES_MANAGE)
  async book(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('vehicleId', ParseUUIDPipe) vehicleId: string,
    @Body() body: BookRentalOutDto,
    @ReqMeta() meta: RequestMeta,
  ): Promise<VehicleRentalOutResponse> {
    return toVehicleRentalOutResponse(
      await this.rentals.book(actor, vehicleId, body, meta),
    );
  }

  /** Rentals booked by the working branch (X-Branch-Id). */
  @Get('vehicle-rentals-out')
  @BranchScoped()
  @RequireTenantPermissions(P.VEHICLES_VIEW)
  async list(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @CurrentBranch() branch: WorkingBranch,
    @Query() query: BookingPageQuery,
  ) {
    const { items, total } = await this.rentals.list(
      actor,
      branch,
      { status: query.status },
      { page: query.page, pageSize: query.pageSize },
    );
    return {
      items: items.map(toVehicleRentalOutResponse),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  @Get('vehicle-rentals-out/:rentalId')
  @RequireTenantPermissions(P.VEHICLES_VIEW)
  async get(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('rentalId', ParseUUIDPipe) rentalId: string,
  ): Promise<VehicleRentalOutResponse> {
    return toVehicleRentalOutResponse(await this.rentals.get(actor, rentalId));
  }

  @Patch('vehicle-rentals-out/:rentalId')
  @RequireTenantPermissions(P.VEHICLES_MANAGE)
  async update(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('rentalId', ParseUUIDPipe) rentalId: string,
    @Body() body: UpdateRentalOutDto,
    @ReqMeta() meta: RequestMeta,
  ): Promise<VehicleRentalOutResponse> {
    return toVehicleRentalOutResponse(
      await this.rentals.update(actor, rentalId, body, meta),
    );
  }

  @Post('vehicle-rentals-out/:rentalId/handover')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(P.VEHICLES_OPERATE)
  async handOver(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('rentalId', ParseUUIDPipe) rentalId: string,
    @Body() body: BookingEventDto,
    @ReqMeta() meta: RequestMeta,
  ): Promise<VehicleRentalOutResponse> {
    return toVehicleRentalOutResponse(
      await this.rentals.handOver(actor, rentalId, body, meta),
    );
  }

  @Post('vehicle-rentals-out/:rentalId/return')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(P.VEHICLES_OPERATE)
  async return(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('rentalId', ParseUUIDPipe) rentalId: string,
    @Body() body: ReturnRentalOutDto,
    @ReqMeta() meta: RequestMeta,
  ): Promise<VehicleRentalOutResponse> {
    return toVehicleRentalOutResponse(
      await this.rentals.return(actor, rentalId, body, meta),
    );
  }

  @Post('vehicle-rentals-out/:rentalId/cancel')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(P.VEHICLES_MANAGE)
  async cancel(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('rentalId', ParseUUIDPipe) rentalId: string,
    @Body() body: CancelBookingDto,
    @ReqMeta() meta: RequestMeta,
  ): Promise<VehicleRentalOutResponse> {
    return toVehicleRentalOutResponse(
      await this.rentals.cancel(actor, rentalId, body.reason, meta),
    );
  }
}
