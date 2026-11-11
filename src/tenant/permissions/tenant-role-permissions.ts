import { TenantRole } from '../../generated/prisma/enums.js';
import { TenantPermission as P } from './tenant-permission.js';

const ALL_PERMISSIONS = Object.values(P);

/** Day-to-day vehicle work every role does (front desk, instructors…). */
const VEHICLE_WORK = [P.VEHICLES_VIEW, P.VEHICLES_OPERATE] as const;

/** Single source of truth for what each tenant role may do. */
export const TENANT_ROLE_PERMISSIONS: Readonly<
  Record<TenantRole, readonly P[]>
> = {
  [TenantRole.OWNER]: ALL_PERMISSIONS,
  [TenantRole.ADMIN]: [
    P.BRANCHES_MANAGE,
    P.STAFF_MANAGE,
    P.INSTRUCTORS_VIEW,
    P.INSTRUCTORS_MANAGE,
    ...VEHICLE_WORK,
    P.VEHICLES_MANAGE,
  ],
  [TenantRole.BRANCH_MANAGER]: [
    P.STAFF_MANAGE,
    P.INSTRUCTORS_VIEW,
    P.INSTRUCTORS_MANAGE,
    ...VEHICLE_WORK,
    P.VEHICLES_MANAGE,
  ],
  [TenantRole.FRONT_DESK]: [P.INSTRUCTORS_VIEW, ...VEHICLE_WORK],
  [TenantRole.INSTRUCTOR]: [P.INSTRUCTORS_VIEW, ...VEHICLE_WORK],
  [TenantRole.ACCOUNTANT]: [P.INSTRUCTORS_VIEW, ...VEHICLE_WORK],
};

export function tenantRoleHasPermissions(
  role: TenantRole,
  required: readonly P[],
): boolean {
  const granted = TENANT_ROLE_PERMISSIONS[role];
  return required.every((permission) => granted.includes(permission));
}
