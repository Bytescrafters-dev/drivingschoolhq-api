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
  CancelBookingDto,
} from '../availability/dto/booking.dto.js';
import {
  BookLoanDto,
  ListLoansQuery,
  UpdateLoanDto,
} from './dto/vehicle-loans.dto.js';
import {
  toVehicleLoanResponse,
  type VehicleLoanResponse,
} from './interfaces/vehicle-loan.response.js';
import { VehicleLoansService } from './vehicle-loans.service.js';

/**
 * Internal loans between branches. Booking, editing and cancelling belong
 * to the lending (home) branch (VEHICLES_MANAGE); handover and return to
 * staff of either branch (VEHICLES_OPERATE).
 */
@Controller('tenant')
@TenantAuth()
export class VehicleLoansController {
  constructor(private readonly loans: VehicleLoansService) {}

  @Post('vehicles/:vehicleId/loans')
  @RequireTenantPermissions(P.VEHICLES_MANAGE)
  async book(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('vehicleId', ParseUUIDPipe) vehicleId: string,
    @Body() body: BookLoanDto,
    @ReqMeta() meta: RequestMeta,
  ): Promise<VehicleLoanResponse> {
    return toVehicleLoanResponse(
      await this.loans.book(actor, vehicleId, body, meta),
    );
  }

  /** Branches the vehicle could be lent to (eligible first, others with why). */
  @Get('vehicles/:vehicleId/loan-targets')
  @RequireTenantPermissions(P.VEHICLES_MANAGE)
  async loanTargets(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('vehicleId', ParseUUIDPipe) vehicleId: string,
  ) {
    return { items: await this.loans.loanTargets(actor, vehicleId) };
  }

  /** Loans the working branch (X-Branch-Id) lends and/or borrows. */
  @Get('vehicle-loans')
  @BranchScoped()
  @RequireTenantPermissions(P.VEHICLES_VIEW)
  async list(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @CurrentBranch() branch: WorkingBranch,
    @Query() query: ListLoansQuery,
  ) {
    const { items, total } = await this.loans.list(
      actor,
      branch,
      { direction: query.direction, status: query.status },
      { page: query.page, pageSize: query.pageSize },
    );
    return {
      items: items.map(toVehicleLoanResponse),
      total,
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  @Get('vehicle-loans/:loanId')
  @RequireTenantPermissions(P.VEHICLES_VIEW)
  async get(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('loanId', ParseUUIDPipe) loanId: string,
  ): Promise<VehicleLoanResponse> {
    return toVehicleLoanResponse(await this.loans.get(actor, loanId));
  }

  @Patch('vehicle-loans/:loanId')
  @RequireTenantPermissions(P.VEHICLES_MANAGE)
  async update(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('loanId', ParseUUIDPipe) loanId: string,
    @Body() body: UpdateLoanDto,
    @ReqMeta() meta: RequestMeta,
  ): Promise<VehicleLoanResponse> {
    return toVehicleLoanResponse(
      await this.loans.update(actor, loanId, body, meta),
    );
  }

  @Post('vehicle-loans/:loanId/handover')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(P.VEHICLES_OPERATE)
  async handOver(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('loanId', ParseUUIDPipe) loanId: string,
    @Body() body: BookingEventDto,
    @ReqMeta() meta: RequestMeta,
  ): Promise<VehicleLoanResponse> {
    return toVehicleLoanResponse(
      await this.loans.handOver(actor, loanId, body, meta),
    );
  }

  @Post('vehicle-loans/:loanId/return')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(P.VEHICLES_OPERATE)
  async return(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('loanId', ParseUUIDPipe) loanId: string,
    @Body() body: BookingEventDto,
    @ReqMeta() meta: RequestMeta,
  ): Promise<VehicleLoanResponse> {
    return toVehicleLoanResponse(
      await this.loans.return(actor, loanId, body, meta),
    );
  }

  @Post('vehicle-loans/:loanId/cancel')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(P.VEHICLES_MANAGE)
  async cancel(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('loanId', ParseUUIDPipe) loanId: string,
    @Body() body: CancelBookingDto,
    @ReqMeta() meta: RequestMeta,
  ): Promise<VehicleLoanResponse> {
    return toVehicleLoanResponse(
      await this.loans.cancel(actor, loanId, body.reason, meta),
    );
  }
}
