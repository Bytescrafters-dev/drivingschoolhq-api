/**
 * Permissions inside a driving school. Authorization checks must use
 * permissions, never role names.
 */
export const TenantPermission = {
  BRANCHES_MANAGE: 'BRANCHES_MANAGE',
  STAFF_MANAGE: 'STAFF_MANAGE',
  /** See instructors and their profiles (every role). */
  INSTRUCTORS_VIEW: 'INSTRUCTORS_VIEW',
  /** Manage other people's instructor profiles (within staff-policy rules). */
  INSTRUCTORS_MANAGE: 'INSTRUCTORS_MANAGE',
  /** See vehicles and their odometer history (every role). */
  VEHICLES_VIEW: 'VEHICLES_VIEW',
  /** Day-to-day vehicle work: details, status, odometer (every role). */
  VEHICLES_OPERATE: 'VEHICLES_OPERATE',
  /** Fleet changes: register, retire, reactivate, transfer. */
  VEHICLES_MANAGE: 'VEHICLES_MANAGE',
} as const;

export type TenantPermission =
  (typeof TenantPermission)[keyof typeof TenantPermission];
