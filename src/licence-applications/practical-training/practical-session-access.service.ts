import { Inject, Injectable } from '@nestjs/common';
import { AppError } from '../../common/errors/app-error.js';
import type { RequestMeta } from '../../common/http/request-meta.js';
import { BranchStatus } from '../../generated/prisma/enums.js';
import {
  type TenantAuditAction,
  TenantAuditTarget,
} from '../../tenant/audit/common/tenant-audit-action.js';
import { TenantAuditService } from '../../tenant/audit/tenant-audit.service.js';
import type { AuthenticatedTenantUser } from '../../tenant/auth/interfaces/authenticated-tenant-user.js';
import { viewerOf } from '../../tenant/branches/branch-access.service.js';
import {
  BRANCH_REPOSITORY,
  type BranchRepository,
} from '../../tenant/branches/interfaces/branch.repository.js';
import { TenantPermission } from '../../tenant/permissions/tenant-permission.js';
import { tenantRoleHasPermissions } from '../../tenant/permissions/tenant-role-permissions.js';
import { branchClosed } from '../applications/application-access.service.js';
import {
  acknowledgedEntry,
  assertAcknowledged,
  type TrainingWarning,
  type WarningAcknowledgement,
} from '../training-schedule/domain/training-warnings.js';
import {
  TRAINING_SCHEDULE_REPOSITORY,
  type TrainingScheduleRepository,
} from '../training-schedule/interfaces/training-schedule.repository.js';
import {
  participantNotFound,
  sessionNotFound,
  turnNotFound,
} from './domain/practical-errors.js';
import {
  type AssignmentRow,
  type ParticipantRow,
  PRACTICAL_TRAINING_REPOSITORY,
  type PracticalTrainingRepository,
  type SessionRow,
} from './interfaces/practical-training.repository.js';

export interface LockedSession {
  session: SessionRow;
  assignment: AssignmentRow | null;
}

export const hasPermission = (
  actor: AuthenticatedTenantUser,
  permission: TenantPermission,
) => tenantRoleHasPermissions(actor.role, [permission]);

/** The staff member currently assigned to teach the session. */
export function isAssigned(
  actor: AuthenticatedTenantUser,
  assignment: AssignmentRow | null,
): boolean {
  return assignment?.instructorTenantUserId === actor.id;
}

export function isAcceptedInstructor(
  actor: AuthenticatedTenantUser,
  { session, assignment }: LockedSession,
): boolean {
  return (
    isAssigned(actor, assignment) &&
    assignment!.status === 'ACCEPTED' &&
    assignment!.sessionRevision === session.revision
  );
}

/**
 * How every use case reaches a practical session: through the session's own
 * branch (never X-Branch-Id), then as the assigned instructor or with the
 * administrative permission. Sessions someone may not know about are 404.
 * Writes take the tenant's training lock first and need the branch ACTIVE.
 */
@Injectable()
export class PracticalSessionAccess {
  constructor(
    @Inject(PRACTICAL_TRAINING_REPOSITORY)
    private readonly practical: PracticalTrainingRepository,
    @Inject(TRAINING_SCHEDULE_REPOSITORY)
    private readonly schedule: TrainingScheduleRepository,
    @Inject(BRANCH_REPOSITORY) private readonly branches: BranchRepository,
    private readonly audit: TenantAuditService,
  ) {}

  /** The administrative view, or the assigned instructor's own session. */
  async readable(
    actor: AuthenticatedTenantUser,
    id: string,
  ): Promise<LockedSession> {
    const session = await this.practical.findSession(actor.tenantId, id);
    if (
      !session ||
      !(await this.branches.findAccessible(viewerOf(actor), session.branchId))
    ) {
      throw sessionNotFound();
    }
    return this.visible(actor, session);
  }

  /** Inside a transaction: takes the training lock, then loads the session. */
  async lock(
    actor: AuthenticatedTenantUser,
    id: string,
  ): Promise<LockedSession> {
    await this.schedule.lock(actor.tenantId);
    const session = await this.practical.findSession(actor.tenantId, id);
    if (!session) throw sessionNotFound();
    const branch = await this.branches.findAccessible(
      viewerOf(actor),
      session.branchId,
    );
    if (!branch) throw sessionNotFound();
    const locked = await this.visible(actor, session);
    if (branch.status !== BranchStatus.ACTIVE) throw branchClosed();
    return locked;
  }

  /** Locks the scheduling scope and loads the booking with its session. */
  async lockParticipant(
    actor: AuthenticatedTenantUser,
    participantId: string,
  ): Promise<LockedSession & { participant: ParticipantRow }> {
    await this.schedule.lock(actor.tenantId);
    const participant = await this.practical.findParticipant(
      actor.tenantId,
      participantId,
    );
    if (!participant) throw participantNotFound();
    try {
      return {
        ...(await this.lock(actor, participant.sessionId)),
        participant,
      };
    } catch (error) {
      if (error instanceof AppError && error.kind === 'NOT_FOUND') {
        throw participantNotFound();
      }
      throw error;
    }
  }

  /** The booking (and turn) of a nested route really are that session's. */
  async assertNested(
    actor: AuthenticatedTenantUser,
    sessionId: string,
    participantId: string,
    turnId?: string,
  ): Promise<void> {
    const participant = await this.practical.findParticipant(
      actor.tenantId,
      participantId,
    );
    if (participant?.sessionId !== sessionId) throw participantNotFound();
    if (!turnId) return;
    const turn = await this.practical.findTurn(actor.tenantId, turnId);
    if (turn?.participantId !== participantId) throw turnNotFound();
  }

  /** Only the current instructor who accepted it; no administrative bypass. */
  assertAcceptedInstructor(
    actor: AuthenticatedTenantUser,
    locked: LockedSession,
  ): AssignmentRow {
    if (isAcceptedInstructor(actor, locked)) return locked.assignment!;
    if (!isAssigned(actor, locked.assignment)) {
      throw new AppError(
        'FORBIDDEN',
        'ASSIGNED_INSTRUCTOR_ONLY',
        'Only the instructor assigned to this session can do this',
      );
    }
    throw new AppError(
      'CONFLICT',
      'ASSIGNMENT_NOT_ACCEPTED',
      'Accept the session’s current details first',
      { status: locked.assignment!.status },
    );
  }

  /** Booking changes: front office, or the accepted instructor. */
  assertCanManageRoster(
    actor: AuthenticatedTenantUser,
    locked: LockedSession,
  ): void {
    if (hasPermission(actor, TenantPermission.PRACTICAL_TRAINING_MANAGE)) {
      return;
    }
    this.assertAcceptedInstructor(actor, locked);
  }

  /** Attendance: the accepted instructor, or staff who may record it. */
  assertCanRecord(actor: AuthenticatedTenantUser, locked: LockedSession): void {
    if (hasPermission(actor, TenantPermission.PRACTICAL_TRAINING_RECORD)) {
      return;
    }
    this.assertAcceptedInstructor(actor, locked);
  }

  /** Audits a session change (same transaction as the change). */
  record(
    actor: AuthenticatedTenantUser,
    session: { id: string; branchId: string },
    meta: RequestMeta,
    entry: { action: TenantAuditAction; metadata: Record<string, unknown> },
  ): Promise<void> {
    return this.audit.record({
      tenantId: actor.tenantId,
      actorTenantUserId: actor.id,
      target: {
        type: TenantAuditTarget.PRACTICAL_TRAINING_SESSION,
        id: session.id,
      },
      branchId: session.branchId,
      meta,
      ...entry,
    });
  }

  /** Requires the current warnings acknowledged. */
  confirm(
    operation: string,
    targetIds: string[],
    warnings: TrainingWarning[],
    answer: WarningAcknowledgement | null | undefined,
  ): void {
    assertAcknowledged(operation, targetIds, warnings, answer);
  }

  /** Audits the warnings that were acknowledged (nothing when there were none). */
  async recordAcknowledged(
    actor: AuthenticatedTenantUser,
    session: { id: string; branchId: string },
    operation: string,
    warnings: TrainingWarning[],
    meta: RequestMeta,
  ): Promise<void> {
    if (warnings.length === 0) return;
    await this.record(
      actor,
      session,
      meta,
      acknowledgedEntry(operation, warnings),
    );
  }

  private async visible(
    actor: AuthenticatedTenantUser,
    session: SessionRow,
  ): Promise<LockedSession> {
    const assignment = await this.practical.currentAssignment(
      actor.tenantId,
      session.id,
    );
    if (
      !isAssigned(actor, assignment) &&
      !hasPermission(actor, TenantPermission.PRACTICAL_TRAINING_VIEW)
    ) {
      throw sessionNotFound();
    }
    return { session, assignment };
  }
}
