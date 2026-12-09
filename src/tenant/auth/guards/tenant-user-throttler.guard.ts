import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import type { TenantAuthenticatedRequest } from '../interfaces/authenticated-tenant-user.js';

/**
 * Rate limits per signed-in tenant user rather than per IP: staff behind
 * one office NAT or mobile carrier NAT (often shared across schools) must
 * not share a bucket. Use on routes that run after TenantAuthGuard; falls
 * back to the IP when no user is attached.
 */
@Injectable()
export class TenantUserThrottlerGuard extends ThrottlerGuard {
  protected override getTracker(
    request: Record<string, unknown>,
  ): Promise<string> {
    const user = (request as unknown as TenantAuthenticatedRequest).tenantUser;
    return Promise.resolve(
      user ? `tenant-user:${user.id}` : `ip:${String(request.ip)}`,
    );
  }
}
