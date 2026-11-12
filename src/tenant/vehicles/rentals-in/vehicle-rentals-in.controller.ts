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
import { ReturnRentalOutDto } from '../rentals-out/dto/vehicle-rentals-out.dto.js';
import {
  BookRentalInDto,
  UpdateRentalInDto,
} from './dto/vehicle-rentals-in.dto.js';
import {
  toVehicleRentalInResponse,
  type VehicleRentalInResponse,
} from './interfaces/vehicle-rental-in.response.js';
import { VehicleRentalsInService } from './vehicle-rentals-in.service.js';

/**
 * Renting outside vehicles, at the renting branch: booking, edits and
 * cancellation need VEHICLES_MANAGE; handover and return VEHICLES_OPERATE.
 */
@Controller('tenant/vehicle-rentals-in')
@TenantAuth()
export class VehicleRentalsInController {
  constructor(private readonly rentals: VehicleRentalsInService) {}

  /** Books a rental for the working branch (X-Branch-Id). */
  @Post()
  @BranchScoped()
  @RequireTenantPermissions(P.VEHICLES_MANAGE)
  async book(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @CurrentBranch() branch: WorkingBranch,
    @Body() body: BookRentalInDto,
    @ReqMeta() meta: RequestMeta,
  ): Promise<VehicleRentalInResponse> {
    return toVehicleRentalInResponse(
      await this.rentals.book(actor, branch, body, meta),
    );
  }

  /** Rentals of the working branch (X-Branch-Id). */
  @Get()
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
      items: items.map(toVehicleRentalInResponse),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  @Get(':rentalId')
  @RequireTenantPermissions(P.VEHICLES_VIEW)
  async get(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('rentalId', ParseUUIDPipe) rentalId: string,
  ): Promise<VehicleRentalInResponse> {
    return toVehicleRentalInResponse(await this.rentals.get(actor, rentalId));
  }

  @Patch(':rentalId')
  @RequireTenantPermissions(P.VEHICLES_MANAGE)
  async update(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('rentalId', ParseUUIDPipe) rentalId: string,
    @Body() body: UpdateRentalInDto,
    @ReqMeta() meta: RequestMeta,
  ): Promise<VehicleRentalInResponse> {
    return toVehicleRentalInResponse(
      await this.rentals.update(actor, rentalId, body, meta),
    );
  }

  @Post(':rentalId/handover')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(P.VEHICLES_OPERATE)
  async handOver(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('rentalId', ParseUUIDPipe) rentalId: string,
    @Body() body: BookingEventDto,
    @ReqMeta() meta: RequestMeta,
  ): Promise<VehicleRentalInResponse> {
    return toVehicleRentalInResponse(
      await this.rentals.handOver(actor, rentalId, body, meta),
    );
  }

  @Post(':rentalId/return')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(P.VEHICLES_OPERATE)
  async return(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('rentalId', ParseUUIDPipe) rentalId: string,
    @Body() body: ReturnRentalOutDto,
    @ReqMeta() meta: RequestMeta,
  ): Promise<VehicleRentalInResponse> {
    return toVehicleRentalInResponse(
      await this.rentals.return(actor, rentalId, body, meta),
    );
  }

  @Post(':rentalId/cancel')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(P.VEHICLES_MANAGE)
  async cancel(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('rentalId', ParseUUIDPipe) rentalId: string,
    @Body() body: CancelBookingDto,
    @ReqMeta() meta: RequestMeta,
  ): Promise<VehicleRentalInResponse> {
    return toVehicleRentalInResponse(
      await this.rentals.cancel(actor, rentalId, body.reason, meta),
    );
  }
}
