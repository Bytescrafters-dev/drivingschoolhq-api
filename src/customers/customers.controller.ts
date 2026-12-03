import {
  Body,
  Controller,
  Delete,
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
import { ReqMeta, type RequestMeta } from '../common/http/request-meta.js';
import {
  CurrentTenantUser,
  RequireTenantPermissions,
  TenantAuth,
} from '../tenant/auth/common/decorators.js';
import type { AuthenticatedTenantUser } from '../tenant/auth/interfaces/authenticated-tenant-user.js';
import {
  BranchScoped,
  CurrentBranch,
} from '../tenant/branches/common/decorators.js';
import type { WorkingBranch } from '../tenant/branches/interfaces/working-branch.js';
import { TenantPermission } from '../tenant/permissions/tenant-permission.js';
import { CustomersService } from './customers.service.js';
import {
  CreateCustomerDto,
  CustomerLookupQuery,
  DeactivateCustomerDto,
  ListCustomersQuery,
  ReplaceDrivingConditionsDto,
  SetProfilePhotoDto,
  UpdateCustomerDto,
} from './dto/customer.dto.js';
import {
  toCustomerResponse,
  toCustomerResultResponse,
  toCustomerSummaryResponse,
  toIdentityLookupResponse,
} from './interfaces/customer.response.js';

/**
 * Customers are school-wide: any staff member with view permission can find
 * and open any customer. X-Branch-Id is needed only to register (it becomes
 * the registering branch) and for the default list scope.
 */
@Controller('tenant/customers')
@TenantAuth()
export class CustomersController {
  constructor(private readonly customers: CustomersService) {}

  @Get()
  @BranchScoped()
  @RequireTenantPermissions(TenantPermission.CUSTOMERS_VIEW)
  async list(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @CurrentBranch() branch: WorkingBranch,
    @Query() query: ListCustomersQuery,
  ) {
    const { items, total } = await this.customers.list(actor, branch, query);
    return { items: items.map(toCustomerSummaryResponse), total };
  }

  /** Exact NIC/passport lookup before registering (declared before :id). */
  @Get('lookup')
  @RequireTenantPermissions(TenantPermission.CUSTOMERS_VIEW)
  async lookup(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Query() query: CustomerLookupQuery,
  ) {
    return toIdentityLookupResponse(
      await this.customers.lookup(actor, query.identity, query.passportCountry),
    );
  }

  @Get(':id')
  @RequireTenantPermissions(TenantPermission.CUSTOMERS_VIEW)
  async get(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return toCustomerResponse(await this.customers.get(actor, id));
  }

  @Post()
  @BranchScoped()
  @RequireTenantPermissions(TenantPermission.CUSTOMERS_MANAGE)
  async create(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @CurrentBranch() branch: WorkingBranch,
    @Body() body: CreateCustomerDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return toCustomerResultResponse(
      await this.customers.create(actor, branch, body, meta),
    );
  }

  @Patch(':id')
  @RequireTenantPermissions(TenantPermission.CUSTOMERS_MANAGE)
  async update(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateCustomerDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return toCustomerResultResponse(
      await this.customers.update(actor, id, body, meta),
    );
  }

  @Put(':id/driving-conditions')
  @RequireTenantPermissions(TenantPermission.CUSTOMERS_MANAGE)
  async replaceConditions(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: ReplaceDrivingConditionsDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return toCustomerResponse(
      await this.customers.replaceConditions(actor, id, body.conditions, meta),
    );
  }

  @Post(':id/deactivate')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(TenantPermission.CUSTOMERS_ADMIN)
  async deactivate(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: DeactivateCustomerDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return toCustomerResponse(
      await this.customers.deactivate(actor, id, body.reason, meta),
    );
  }

  @Post(':id/reactivate')
  @HttpCode(HttpStatus.OK)
  @RequireTenantPermissions(TenantPermission.CUSTOMERS_ADMIN)
  async reactivate(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @ReqMeta() meta: RequestMeta,
  ) {
    return toCustomerResponse(await this.customers.reactivate(actor, id, meta));
  }

  /** Sets or replaces the current photo with a finished upload. */
  @Put(':id/profile-photo')
  @RequireTenantPermissions(TenantPermission.CUSTOMERS_MANAGE)
  async setProfilePhoto(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: SetProfilePhotoDto,
    @ReqMeta() meta: RequestMeta,
  ) {
    return toCustomerResponse(
      await this.customers.setProfilePhoto(actor, id, body.fileId, meta),
    );
  }

  @Delete(':id/profile-photo')
  @RequireTenantPermissions(TenantPermission.CUSTOMERS_MANAGE)
  async removeProfilePhoto(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
    @ReqMeta() meta: RequestMeta,
  ) {
    return toCustomerResponse(
      await this.customers.removeProfilePhoto(actor, id, meta),
    );
  }

  /** A short-lived signed URL; fetch it when showing the photo. */
  @Get(':id/profile-photo')
  @RequireTenantPermissions(TenantPermission.CUSTOMERS_VIEW)
  profilePhotoUrl(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.customers.profilePhotoUrl(actor, id);
  }
}
