import { TenantRole } from '../../generated/prisma/enums.js';
import { TenantPermission } from './tenant-permission.js';
import {
  TENANT_ROLE_PERMISSIONS,
  tenantRoleHasPermissions,
} from './tenant-role-permissions.js';

describe('tenant role permissions', () => {
  it('maps every role', () => {
    expect(Object.keys(TENANT_ROLE_PERMISSIONS).sort()).toEqual(
      Object.values(TenantRole).sort(),
    );
  });

  it('lets only owners and admins manage branches', () => {
    const allowed = Object.values(TenantRole).filter((role) =>
      tenantRoleHasPermissions(role, [TenantPermission.BRANCHES_MANAGE]),
    );
    expect(allowed.sort()).toEqual([TenantRole.ADMIN, TenantRole.OWNER]);
  });

  it('lets every role view instructors', () => {
    for (const role of Object.values(TenantRole)) {
      expect(
        tenantRoleHasPermissions(role, [TenantPermission.INSTRUCTORS_VIEW]),
      ).toBe(true);
    }
  });

  it('lets owners, admins and branch managers manage instructors', () => {
    const allowed = Object.values(TenantRole).filter((role) =>
      tenantRoleHasPermissions(role, [TenantPermission.INSTRUCTORS_MANAGE]),
    );
    expect(allowed.sort()).toEqual(
      [TenantRole.ADMIN, TenantRole.BRANCH_MANAGER, TenantRole.OWNER].sort(),
    );
  });

  it('lets every role view and operate vehicles', () => {
    for (const role of Object.values(TenantRole)) {
      expect(
        tenantRoleHasPermissions(role, [
          TenantPermission.VEHICLES_VIEW,
          TenantPermission.VEHICLES_OPERATE,
        ]),
      ).toBe(true);
    }
  });

  it('lets owners, admins and branch managers manage the fleet', () => {
    const allowed = Object.values(TenantRole).filter((role) =>
      tenantRoleHasPermissions(role, [TenantPermission.VEHICLES_MANAGE]),
    );
    expect(allowed.sort()).toEqual(
      [TenantRole.ADMIN, TenantRole.BRANCH_MANAGER, TenantRole.OWNER].sort(),
    );
  });

  it('requires every listed permission', () => {
    expect(tenantRoleHasPermissions(TenantRole.FRONT_DESK, [])).toBe(true);
    expect(
      tenantRoleHasPermissions(TenantRole.FRONT_DESK, [
        TenantPermission.BRANCHES_MANAGE,
      ]),
    ).toBe(false);
  });

  it('lets every role view customers, including their driving conditions', () => {
    for (const role of Object.values(TenantRole)) {
      expect(
        tenantRoleHasPermissions(role, [TenantPermission.CUSTOMERS_VIEW]),
      ).toBe(true);
    }
  });

  it('lets front-office roles register and edit customers', () => {
    const allowed = Object.values(TenantRole).filter((role) =>
      tenantRoleHasPermissions(role, [TenantPermission.CUSTOMERS_MANAGE]),
    );
    expect(allowed.sort()).toEqual(
      [
        TenantRole.ADMIN,
        TenantRole.BRANCH_MANAGER,
        TenantRole.FRONT_DESK,
        TenantRole.OWNER,
      ].sort(),
    );
  });

  it('lets owners, admins and branch managers deactivate customers', () => {
    const allowed = Object.values(TenantRole).filter((role) =>
      tenantRoleHasPermissions(role, [TenantPermission.CUSTOMERS_ADMIN]),
    );
    expect(allowed.sort()).toEqual(
      [TenantRole.ADMIN, TenantRole.BRANCH_MANAGER, TenantRole.OWNER].sort(),
    );
  });

  it('lets front-office roles print Student Training IDs and instructors scan them', () => {
    const roles = (permission: TenantPermission) =>
      Object.values(TenantRole)
        .filter((role) => tenantRoleHasPermissions(role, [permission]))
        .sort();
    const desk = [
      TenantRole.ADMIN,
      TenantRole.BRANCH_MANAGER,
      TenantRole.FRONT_DESK,
      TenantRole.OWNER,
    ];
    expect(roles(TenantPermission.STUDENT_ID_PRINT)).toEqual(desk.sort());
    expect(roles(TenantPermission.APPLICATIONS_SCAN)).toEqual(
      [...desk, TenantRole.INSTRUCTOR].sort(),
    );
  });

  it('keeps medical records to front-office roles (instructors and accountants see only the stage)', () => {
    const allowed = Object.values(TenantRole).filter((role) =>
      tenantRoleHasPermissions(role, [
        TenantPermission.MEDICAL_ASSESSMENTS_VIEW,
        TenantPermission.MEDICAL_ASSESSMENTS_MANAGE,
      ]),
    );
    expect(allowed.sort()).toEqual(
      [
        TenantRole.ADMIN,
        TenantRole.BRANCH_MANAGER,
        TenantRole.FRONT_DESK,
        TenantRole.OWNER,
      ].sort(),
    );
  });

  it('lets every role but accountants train theory; front office runs it', () => {
    const roles = (permission: TenantPermission) =>
      Object.values(TenantRole)
        .filter((role) => tenantRoleHasPermissions(role, [permission]))
        .sort();
    const desk = [
      TenantRole.ADMIN,
      TenantRole.BRANCH_MANAGER,
      TenantRole.FRONT_DESK,
      TenantRole.OWNER,
    ].sort();
    expect(roles(TenantPermission.THEORY_TRAINING_TRAIN)).toEqual(
      [...desk, TenantRole.INSTRUCTOR].sort(),
    );
    for (const permission of [
      TenantPermission.THEORY_TRAINING_VIEW,
      TenantPermission.THEORY_TRAINING_MANAGE,
      TenantPermission.THEORY_TRAINING_RECORD,
      TenantPermission.THEORY_TRAINING_CORRECT,
    ]) {
      expect(roles(permission)).toEqual(desk);
    }
  });

  it('lets every role take practical sessions (the profile decides who qualifies); front office runs them', () => {
    const roles = (permission: TenantPermission) =>
      Object.values(TenantRole)
        .filter((role) => tenantRoleHasPermissions(role, [permission]))
        .sort();
    expect(roles(TenantPermission.PRACTICAL_TRAINING_TRAIN)).toEqual(
      Object.values(TenantRole).sort(),
    );
    for (const permission of [
      TenantPermission.PRACTICAL_TRAINING_VIEW,
      TenantPermission.PRACTICAL_TRAINING_MANAGE,
      TenantPermission.PRACTICAL_TRAINING_RECORD,
      TenantPermission.PRACTICAL_TRAINING_CORRECT,
    ]) {
      expect(roles(permission)).toEqual(
        [
          TenantRole.ADMIN,
          TenantRole.BRANCH_MANAGER,
          TenantRole.FRONT_DESK,
          TenantRole.OWNER,
        ].sort(),
      );
    }
  });

  it('lets office roles read learner permits; front office records them; managers correct; instructors get none', () => {
    const roles = (permission: TenantPermission) =>
      Object.values(TenantRole)
        .filter((role) => tenantRoleHasPermissions(role, [permission]))
        .sort();
    expect(roles(TenantPermission.LEARNER_PERMIT_VIEW)).toEqual(
      [
        TenantRole.ACCOUNTANT,
        TenantRole.ADMIN,
        TenantRole.BRANCH_MANAGER,
        TenantRole.FRONT_DESK,
        TenantRole.OWNER,
      ].sort(),
    );
    expect(roles(TenantPermission.LEARNER_PERMIT_MANAGE)).toEqual(
      [
        TenantRole.ADMIN,
        TenantRole.BRANCH_MANAGER,
        TenantRole.FRONT_DESK,
        TenantRole.OWNER,
      ].sort(),
    );
    expect(roles(TenantPermission.LEARNER_PERMIT_CORRECT)).toEqual(
      [TenantRole.ADMIN, TenantRole.BRANCH_MANAGER, TenantRole.OWNER].sort(),
    );
  });

  it('lets every role read written tests; front office records them; managers correct', () => {
    const roles = (permission: TenantPermission) =>
      Object.values(TenantRole)
        .filter((role) => tenantRoleHasPermissions(role, [permission]))
        .sort();
    expect(roles(TenantPermission.WRITTEN_TEST_VIEW)).toEqual(
      Object.values(TenantRole).sort(),
    );
    expect(roles(TenantPermission.WRITTEN_TEST_MANAGE)).toEqual(
      [
        TenantRole.ADMIN,
        TenantRole.BRANCH_MANAGER,
        TenantRole.FRONT_DESK,
        TenantRole.OWNER,
      ].sort(),
    );
    expect(roles(TenantPermission.WRITTEN_TEST_CORRECT)).toEqual(
      [TenantRole.ADMIN, TenantRole.BRANCH_MANAGER, TenantRole.OWNER].sort(),
    );
  });
});
