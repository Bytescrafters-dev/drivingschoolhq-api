import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../common/clock/clock.js';
import type { AuthenticatedTenantUser } from '../../tenant/auth/interfaces/authenticated-tenant-user.js';
import { viewerOf } from '../../tenant/branches/branch-access.service.js';
import {
  BRANCH_REPOSITORY,
  type BranchRepository,
} from '../../tenant/branches/interfaces/branch.repository.js';
import {
  occupiedPeriod,
  overlaps,
  type Period,
} from './domain/training-period.js';
import type { TrainingWarning } from './domain/training-warnings.js';
import {
  TRAINING_SCHEDULE_REPOSITORY,
  type TrainingScheduleRepository,
  type TrainingWindow,
} from './interfaces/training-schedule.repository.js';

export interface OverlapScope {
  /** The session being changed (never clashes with itself). */
  excludeSessionId?: string | null;
  /** Rescheduling: the booking being given up doesn't clash either. */
  alsoExcludeSessionId?: string | null;
  /** Theory asks for PRACTICAL only: theory/theory stays a hard conflict. */
  type?: TrainingWindow['type'];
}

/**
 * Overlapping bookings as warnings, the same whichever module the change
 * comes from. A session is a shared window, not the time anyone drives, so
 * overlaps are allowed once acknowledged; actual driving is exclusive and
 * checked when a turn starts.
 */
@Injectable()
export class TrainingOverlapsService {
  constructor(
    @Inject(TRAINING_SCHEDULE_REPOSITORY)
    private readonly schedule: TrainingScheduleRepository,
    @Inject(BRANCH_REPOSITORY) private readonly branches: BranchRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async instructorWarnings(
    actor: AuthenticatedTenantUser,
    instructorTenantUserId: string,
    period: Period,
    scope: OverlapScope,
  ): Promise<TrainingWarning[]> {
    const windows = this.clashing(
      await this.schedule.instructorWindows(
        actor.tenantId,
        instructorTenantUserId,
        period,
      ),
      period,
      scope,
    );
    if (windows.length === 0) return [];
    return [
      {
        code: 'INSTRUCTOR_SCHEDULE_OVERLAP',
        message: 'The instructor has other training at that time',
        details: { conflicts: await this.visible(actor, windows) },
        facts: [instructorTenantUserId, factsOf(windows)],
      },
    ];
  }

  async applicantWarnings(
    actor: AuthenticatedTenantUser,
    applicant: { applicationId: string; customerId: string },
    period: Period,
    scope: OverlapScope,
  ): Promise<TrainingWarning[]> {
    const windows = this.clashing(
      await this.schedule.applicantWindows(
        actor.tenantId,
        applicant.customerId,
        period,
      ),
      period,
      scope,
    );
    if (windows.length === 0) return [];
    return [
      {
        code: 'APPLICANT_SCHEDULE_OVERLAP',
        message: 'The applicant has other training booked at that time',
        details: {
          applicationId: applicant.applicationId,
          conflicts: await this.visible(actor, windows),
        },
        facts: [applicant.applicationId, factsOf(windows)],
      },
    ];
  }

  private clashing(
    windows: TrainingWindow[],
    period: Period,
    scope: OverlapScope,
  ): TrainingWindow[] {
    const now = this.clock.now();
    return windows.filter(
      (w) =>
        (!scope.type || w.type === scope.type) &&
        w.sessionId !== scope.excludeSessionId &&
        w.sessionId !== scope.alsoExcludeSessionId &&
        overlaps(period, occupiedPeriod(w, now)),
    );
  }

  /** Sessions of branches the actor can't see are reduced to their times. */
  private async visible(
    actor: AuthenticatedTenantUser,
    windows: TrainingWindow[],
  ) {
    const mine = new Set(
      (
        await this.branches.listAccessible(viewerOf(actor), {
          includeClosed: true,
        })
      ).map((b) => b.id),
    );
    return windows.map((w) => ({
      type: w.type,
      scheduledStartAt: w.scheduledStartAt,
      scheduledEndAt: w.scheduledEndAt,
      ...(mine.has(w.branchId)
        ? { sessionId: w.sessionId, vehicleClassCode: w.vehicleClassCode }
        : { sessionId: null, vehicleClassCode: null }),
    }));
  }
}

function factsOf(windows: TrainingWindow[]) {
  return windows.map((w) => [
    w.sessionId,
    w.scheduledStartAt.getTime(),
    w.scheduledEndAt.getTime(),
  ]);
}
