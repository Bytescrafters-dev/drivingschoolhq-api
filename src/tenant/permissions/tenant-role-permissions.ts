import { TenantRole } from '../../generated/prisma/enums.js';
import { TenantPermission as P } from './tenant-permission.js';

const ALL_PERMISSIONS = Object.values(P);

/** Day-to-day vehicle work every role does (front desk, instructors…). */
const VEHICLE_WORK = [P.VEHICLES_VIEW, P.VEHICLES_OPERATE] as const;

/** Front-office customer work: register and keep profiles up to date. */
const CUSTOMER_DESK = [P.CUSTOMERS_VIEW, P.CUSTOMERS_MANAGE] as const;

/** Front-office licence-application work (front desk runs it day to day). */
const APPLICATION_DESK = [P.APPLICATIONS_VIEW, P.APPLICATIONS_MANAGE] as const;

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
    ...CUSTOMER_DESK,
    P.CUSTOMERS_ADMIN,
    ...APPLICATION_DESK,
    P.APPLICATIONS_ADMIN,
  ],
  [TenantRole.BRANCH_MANAGER]: [
    P.STAFF_MANAGE,
    P.INSTRUCTORS_VIEW,
    P.INSTRUCTORS_MANAGE,
    ...VEHICLE_WORK,
    P.VEHICLES_MANAGE,
    ...CUSTOMER_DESK,
    P.CUSTOMERS_ADMIN,
    ...APPLICATION_DESK,
    P.APPLICATIONS_ADMIN,
  ],
  [TenantRole.FRONT_DESK]: [
    P.INSTRUCTORS_VIEW,
    ...VEHICLE_WORK,
    ...CUSTOMER_DESK,
    ...APPLICATION_DESK,
  ],
  [TenantRole.INSTRUCTOR]: [
    P.INSTRUCTORS_VIEW,
    ...VEHICLE_WORK,
    P.CUSTOMERS_VIEW,
    P.APPLICATIONS_VIEW,
  ],
  [TenantRole.ACCOUNTANT]: [
    P.INSTRUCTORS_VIEW,
    ...VEHICLE_WORK,
    P.CUSTOMERS_VIEW,
    P.APPLICATIONS_VIEW,
  ],
};

export function tenantRoleHasPermissions(
  role: TenantRole,
  required: readonly P[],
): boolean {
  const granted = TENANT_ROLE_PERMISSIONS[role];
  return required.every((permission) => granted.includes(permission));
}
