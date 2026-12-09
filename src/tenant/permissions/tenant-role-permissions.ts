import { TenantRole } from '../../generated/prisma/enums.js';
import { TenantPermission as P } from './tenant-permission.js';

const ALL_PERMISSIONS = Object.values(P);

/** Day-to-day vehicle work every role does (front desk, instructors…). */
const VEHICLE_WORK = [P.VEHICLES_VIEW, P.VEHICLES_OPERATE] as const;

/** Front-office customer work: register and keep profiles up to date. */
const CUSTOMER_DESK = [P.CUSTOMERS_VIEW, P.CUSTOMERS_MANAGE] as const;

/** Front-office licence-application work (front desk runs it day to day). */
const APPLICATION_DESK = [
  P.APPLICATIONS_VIEW,
  P.APPLICATIONS_MANAGE,
  P.STUDENT_ID_PRINT,
  P.APPLICATIONS_SCAN,
  P.MEDICAL_ASSESSMENTS_VIEW,
  P.MEDICAL_ASSESSMENTS_MANAGE,
] as const;

/**
 * Application money work. Front desk and accountants hold all of it: schools
 * often run with front desk alone, so accountability comes from required
 * reasons, the recorded actor and append-only history, not from blocking.
 */
const APPLICATION_FINANCE = [
  P.APPLICATION_FINANCE_VIEW,
  P.APPLICATION_PAYMENTS_RECORD,
  P.APPLICATION_PRICE_REVISE,
  P.APPLICATION_PAYMENTS_CORRECT,
  P.APPLICATION_BALANCE_WAIVE,
] as const;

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
    ...APPLICATION_FINANCE,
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
    ...APPLICATION_FINANCE,
  ],
  [TenantRole.FRONT_DESK]: [
    P.INSTRUCTORS_VIEW,
    ...VEHICLE_WORK,
    ...CUSTOMER_DESK,
    ...APPLICATION_DESK,
    ...APPLICATION_FINANCE,
  ],
  [TenantRole.INSTRUCTOR]: [
    P.INSTRUCTORS_VIEW,
    ...VEHICLE_WORK,
    P.CUSTOMERS_VIEW,
    P.APPLICATIONS_VIEW,
    P.APPLICATIONS_SCAN,
  ],
  [TenantRole.ACCOUNTANT]: [
    P.INSTRUCTORS_VIEW,
    ...VEHICLE_WORK,
    P.CUSTOMERS_VIEW,
    P.APPLICATIONS_VIEW,
    ...APPLICATION_FINANCE,
  ],
};

export function tenantRoleHasPermissions(
  role: TenantRole,
  required: readonly P[],
): boolean {
  const granted = TENANT_ROLE_PERMISSIONS[role];
  return required.every((permission) => granted.includes(permission));
}
