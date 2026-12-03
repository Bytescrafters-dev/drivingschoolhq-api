import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { expectAppError } from '../../../../test/support/fakes.js';
import {
  TenantAccessStatus,
  TenantRole,
  TenantUserBranchAccess,
} from '../../../generated/prisma/enums.js';
import { TENANT_ALLOW_WHILE_SUSPENDED } from '../common/metadata-keys.js';
import type { TenantAuthenticatedRequest } from '../interfaces/authenticated-tenant-user.js';
import { TenantAccessGuard } from './tenant-access.guard.js';

const USER = {
  id: 'user-1',
  tenantId: 'tenant-1',
  email: 'owner@school.lk',
  fullName: 'Owner',
  role: TenantRole.OWNER,
  sessionId: 'session-1',
  mustChangePassword: false,
  branchAccess: TenantUserBranchAccess.ALL,
  defaultBranchId: 'branch-1',
};

function run(
  method: string,
  status: TenantAccessStatus | null,
  options: { allowWhileSuspended?: boolean; authenticated?: boolean } = {},
): Promise<boolean> {
  const handler = () => undefined;
  if (options.allowWhileSuspended) {
    Reflect.defineMetadata(TENANT_ALLOW_WHILE_SUSPENDED, true, handler);
  }
  const request: Partial<TenantAuthenticatedRequest> = {
    method,
    tenantUser: options.authenticated === false ? undefined : USER,
    tenantAccessStatus: status,
  };
  const context = {
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => handler,
    getClass: () => class {},
  } as unknown as ExecutionContext;
  return Promise.resolve().then(() =>
    new TenantAccessGuard(new Reflector()).canActivate(context),
  );
}

const WRITES = ['POST', 'PATCH', 'PUT', 'DELETE'];

describe('TenantAccessGuard', () => {
  it.each([TenantAccessStatus.ACTIVE, TenantAccessStatus.GRACE_PERIOD])(
    'allows reads and writes while %s',
    async (status) => {
      for (const method of ['GET', ...WRITES]) {
        await expect(run(method, status)).resolves.toBe(true);
      }
    },
  );

  it('keeps a suspended school read-only', async () => {
    await expect(run('GET', TenantAccessStatus.SUSPENDED)).resolves.toBe(true);
    await expect(run('HEAD', TenantAccessStatus.SUSPENDED)).resolves.toBe(true);
    for (const method of WRITES) {
      await expectAppError(
        run(method, TenantAccessStatus.SUSPENDED),
        'TENANT_SUSPENDED',
      );
    }
  });

  it('fails closed for writes when the access record is missing', async () => {
    await expect(run('GET', null)).resolves.toBe(true);
    await expectAppError(run('POST', null), 'TENANT_SUSPENDED');
  });

  it('lets opted-out routes (logout, own password) write while suspended', async () => {
    await expect(
      run('POST', TenantAccessStatus.SUSPENDED, { allowWhileSuspended: true }),
    ).resolves.toBe(true);
  });

  it('requires authentication first', async () => {
    await expectAppError(
      run('GET', TenantAccessStatus.ACTIVE, { authenticated: false }),
      'AUTHENTICATION_REQUIRED',
    );
  });
});
