import {
  applyDecorators,
  createParamDecorator,
  ExecutionContext,
  SetMetadata,
  UseGuards,
} from '@nestjs/common';
import type { TenantPermission } from '../../permissions/tenant-permission.js';
import { TenantAccessGuard } from '../guards/tenant-access.guard.js';
import { TenantAuthGuard } from '../guards/tenant-auth.guard.js';
import { TenantPermissionGuard } from '../guards/tenant-permission.guard.js';
import type {
  AuthenticatedTenantUser,
  TenantAuthenticatedRequest,
} from '../interfaces/authenticated-tenant-user.js';
import {
  REQUIRED_TENANT_PERMISSIONS,
  TENANT_ALLOW_PASSWORD_CHANGE_REQUIRED,
  TENANT_ALLOW_WHILE_SUSPENDED,
} from './metadata-keys.js';

/**
 * Requires an authenticated, active tenant user session, business access for
 * writes (a suspended school is read-only), plus the permissions declared
 * with @RequireTenantPermissions().
 */
export const TenantAuth = () =>
  applyDecorators(
    UseGuards(TenantAuthGuard, TenantAccessGuard, TenantPermissionGuard),
  );

export const RequireTenantPermissions = (...permissions: TenantPermission[]) =>
  SetMetadata(REQUIRED_TENANT_PERMISSIONS, permissions);

/** Lets tenant users with a temporary password reach this handler. */
export const TenantAllowPasswordChangeRequired = () =>
  SetMetadata(TENANT_ALLOW_PASSWORD_CHANGE_REQUIRED, true);

/**
 * Lets this write route run while the school is suspended (sign-out, own
 * password). Business operations must never use it.
 */
export const TenantAllowWhileSuspended = () =>
  SetMetadata(TENANT_ALLOW_WHILE_SUSPENDED, true);

export const CurrentTenantUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthenticatedTenantUser => {
    const request = ctx.switchToHttp().getRequest<TenantAuthenticatedRequest>();
    if (!request.tenantUser) {
      throw new Error('CurrentTenantUser used on a route without TenantAuth()');
    }
    return request.tenantUser;
  },
);
