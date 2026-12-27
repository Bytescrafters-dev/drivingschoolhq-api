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

/** Running written test training (front office and managers). */
const THEORY_DESK = [
  P.THEORY_TRAINING_VIEW,
  P.THEORY_TRAINING_MANAGE,
  P.THEORY_TRAINING_TRAIN,
  P.THEORY_TRAINING_RECORD,
  P.THEORY_TRAINING_CORRECT,
] as const;

/**
 * Running practical training. TRAIN goes to every role: who may teach is
 * decided by a completed instructor profile, not by the role.
 */
const PRACTICAL_DESK = [
  P.PRACTICAL_TRAINING_VIEW,
  P.PRACTICAL_TRAINING_MANAGE,
  P.PRACTICAL_TRAINING_TRAIN,
  P.PRACTICAL_TRAINING_RECORD,
  P.PRACTICAL_TRAINING_CORRECT,
] as const;

/** Official written tests: front office records them; managers correct. */
const WRITTEN_TEST_DESK = [P.WRITTEN_TEST_VIEW, P.WRITTEN_TEST_MANAGE] as const;

/**
 * Official practical tests: front office schedules and records; anyone in
 * the branch with RECORD (instructors too, whatever classes they teach)
 * records the official result; managers correct.
 */
const PRACTICAL_TEST_DESK = [
  P.PRACTICAL_TEST_VIEW,
  P.PRACTICAL_TEST_SCHEDULE,
  P.PRACTICAL_TEST_RECORD,
] as const;

/**
 * The final step: front office records the DMT endorsement and completes
 * settled applications; managers correct issuance evidence.
 */
const ISSUANCE_DESK = [
  P.LICENCE_ISSUANCE_RECORD,
  P.APPLICATIONS_COMPLETE,
] as const;

/** Learner permits: front office records them; managers correct. */
const LEARNER_PERMIT_DESK = [
  P.LEARNER_PERMIT_VIEW,
  P.LEARNER_PERMIT_MANAGE,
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
    ...THEORY_DESK,
    ...PRACTICAL_DESK,
    ...WRITTEN_TEST_DESK,
    P.WRITTEN_TEST_CORRECT,
    ...PRACTICAL_TEST_DESK,
    P.PRACTICAL_TEST_CORRECT,
    ...LEARNER_PERMIT_DESK,
    P.LEARNER_PERMIT_CORRECT,
    ...ISSUANCE_DESK,
    P.LICENCE_ISSUANCE_CORRECT,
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
    ...THEORY_DESK,
    ...PRACTICAL_DESK,
    ...WRITTEN_TEST_DESK,
    P.WRITTEN_TEST_CORRECT,
    ...PRACTICAL_TEST_DESK,
    P.PRACTICAL_TEST_CORRECT,
    ...LEARNER_PERMIT_DESK,
    P.LEARNER_PERMIT_CORRECT,
    ...ISSUANCE_DESK,
    P.LICENCE_ISSUANCE_CORRECT,
    ...APPLICATION_FINANCE,
  ],
  // Small schools: front desk may also teach theory (the school assigns
  // qualified people).
  [TenantRole.FRONT_DESK]: [
    P.INSTRUCTORS_VIEW,
    ...VEHICLE_WORK,
    ...CUSTOMER_DESK,
    ...APPLICATION_DESK,
    ...THEORY_DESK,
    ...PRACTICAL_DESK,
    ...WRITTEN_TEST_DESK,
    ...PRACTICAL_TEST_DESK,
    ...LEARNER_PERMIT_DESK,
    ...ISSUANCE_DESK,
    ...APPLICATION_FINANCE,
  ],
  [TenantRole.INSTRUCTOR]: [
    P.INSTRUCTORS_VIEW,
    ...VEHICLE_WORK,
    P.CUSTOMERS_VIEW,
    P.APPLICATIONS_VIEW,
    P.APPLICATIONS_SCAN,
    P.THEORY_TRAINING_TRAIN,
    P.PRACTICAL_TRAINING_TRAIN,
    P.WRITTEN_TEST_VIEW,
    P.PRACTICAL_TEST_VIEW,
    P.PRACTICAL_TEST_RECORD,
  ],
  [TenantRole.ACCOUNTANT]: [
    P.INSTRUCTORS_VIEW,
    ...VEHICLE_WORK,
    P.CUSTOMERS_VIEW,
    P.APPLICATIONS_VIEW,
    P.PRACTICAL_TRAINING_TRAIN,
    P.WRITTEN_TEST_VIEW,
    P.PRACTICAL_TEST_VIEW,
    P.LEARNER_PERMIT_VIEW,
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
