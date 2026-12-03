import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import { ReqMeta, type RequestMeta } from '../../common/http/request-meta.js';
import {
  CurrentTenantUser,
  TenantAllowPasswordChangeRequired,
  TenantAllowWhileSuspended,
  TenantAuth,
} from './common/decorators.js';
import {
  TenantChangePasswordDto,
  TenantLoginDto,
  TenantRefreshDto,
} from './dto/tenant-auth.dto.js';
import type { AuthenticatedTenantUser } from './interfaces/authenticated-tenant-user.js';
import {
  TenantAuthService,
  type TenantAuthTokens,
} from './tenant-auth.service.js';

@Controller('tenant/auth')
export class TenantAuthController {
  constructor(private readonly auth: TenantAuthService) {}

  @Post('login')
  @HttpCode(HttpStatus.OK)
  @UseGuards(ThrottlerGuard)
  login(
    @Body() body: TenantLoginDto,
    @ReqMeta() meta: RequestMeta,
  ): Promise<TenantAuthTokens> {
    return this.auth.login(body.dsCode, body.email, body.password, meta);
  }

  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @UseGuards(ThrottlerGuard)
  refresh(
    @Body() body: TenantRefreshDto,
    @ReqMeta() meta: RequestMeta,
  ): Promise<TenantAuthTokens> {
    return this.auth.refresh(body.refreshToken, meta);
  }

  @Post('logout')
  @HttpCode(HttpStatus.NO_CONTENT)
  @TenantAuth()
  @TenantAllowPasswordChangeRequired()
  @TenantAllowWhileSuspended()
  logout(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @ReqMeta() meta: RequestMeta,
  ): Promise<void> {
    return this.auth.logout(actor, meta);
  }

  @Post('change-password')
  @HttpCode(HttpStatus.NO_CONTENT)
  @TenantAuth()
  @TenantAllowPasswordChangeRequired()
  @TenantAllowWhileSuspended()
  changePassword(
    @CurrentTenantUser() actor: AuthenticatedTenantUser,
    @Body() body: TenantChangePasswordDto,
    @ReqMeta() meta: RequestMeta,
  ): Promise<void> {
    return this.auth.changePassword(
      actor,
      body.currentPassword,
      body.newPassword,
      meta,
    );
  }

  @Get('me')
  @TenantAuth()
  @TenantAllowPasswordChangeRequired()
  async me(@CurrentTenantUser() actor: AuthenticatedTenantUser) {
    const { user, phone, tenant, branches, permissions } =
      await this.auth.me(actor);
    return {
      user: {
        id: user.id,
        email: user.email,
        fullName: user.fullName,
        phone,
        role: user.role,
        mustChangePassword: user.mustChangePassword,
        branchAccess: user.branchAccess,
        /** Branch to open after login; null when no branch is workable. */
        defaultBranchId: branches.defaultBranchId,
        /** UX hint only; every endpoint enforces its own permission. */
        permissions: [...permissions],
      },
      tenant: {
        id: tenant.id,
        dsCode: tenant.dsCode,
        displayName: tenant.displayName,
        accessStatus: tenant.accessStatus,
      },
      /** ACTIVE branches the user can switch between (send as X-Branch-Id). */
      branches: branches.branches.map((branch) => ({
        id: branch.id,
        name: branch.name,
        district: branch.district,
        isDefault: branch.id === branches.defaultBranchId,
      })),
    };
  }
}
