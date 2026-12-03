import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AppError } from '../../../common/errors/app-error.js';
import {
  TenantAccessStatus,
  type TenantAccessStatus as AccessStatus,
} from '../../../generated/prisma/enums.js';
import { TENANT_ALLOW_WHILE_SUSPENDED } from '../common/metadata-keys.js';
import type { TenantAuthenticatedRequest } from '../interfaces/authenticated-tenant-user.js';

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Business access that allows changes; GRACE_PERIOD keeps full access. */
const WRITABLE: ReadonlySet<AccessStatus> = new Set([
  TenantAccessStatus.ACTIVE,
  TenantAccessStatus.GRACE_PERIOD,
]);

/**
 * Central tenant-access enforcement (runs after TenantAuthGuard). A suspended
 * school — or one without an access record (fail closed) — is read-only:
 * every write route answers TENANT_SUSPENDED unless it opts out with
 * @TenantAllowWhileSuspended(). Users and sessions are never disabled.
 */
@Injectable()
export class TenantAccessGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context
      .switchToHttp()
      .getRequest<TenantAuthenticatedRequest>();
    if (!request.tenantUser) {
      throw new AppError(
        'UNAUTHORIZED',
        'AUTHENTICATION_REQUIRED',
        'Authentication required',
      );
    }
    if (READ_METHODS.has(request.method.toUpperCase())) return true;
    const status = request.tenantAccessStatus ?? null;
    if (status !== null && WRITABLE.has(status)) return true;
    const allowed = this.reflector.getAllAndOverride<boolean>(
      TENANT_ALLOW_WHILE_SUSPENDED,
      [context.getHandler(), context.getClass()],
    );
    if (allowed) return true;
    throw new AppError(
      'FORBIDDEN',
      'TENANT_SUSPENDED',
      "Your school's access is suspended. You can view your data, but changes are blocked until access is restored",
    );
  }
}
