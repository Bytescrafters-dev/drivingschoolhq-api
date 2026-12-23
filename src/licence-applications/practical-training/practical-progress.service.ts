import { Inject, Injectable } from '@nestjs/common';
import {
  ApplicationStageType,
  type StageApplicability,
} from '../../generated/prisma/enums.js';
import {
  type ApplicationVehicleClassRow,
  LICENCE_APPLICATION_REPOSITORY,
  type LicenceApplicationRepository,
} from '../applications/interfaces/licence-application.repository.js';
import {
  APPLICATION_STAGE_REPOSITORY,
  type ApplicationStageRepository,
  type StageRow,
} from '../stages/interfaces/application-stage.repository.js';
import { effectiveApplicability } from '../stages/stage-rules.js';
import { groupBy } from './domain/group-by.js';
import {
  type OverallPracticalStatus,
  overallPractical,
  type PracticalProgress,
  practicalProgress,
  type ProgressBooking,
} from './domain/practical-progress.js';
import {
  type ParticipantRow,
  PRACTICAL_TRAINING_REPOSITORY,
  type PracticalTrainingRepository,
} from './interfaces/practical-training.repository.js';

export interface PracticalClassState {
  class: ApplicationVehicleClassRow;
  /** The class's PRACTICAL_TRAINING stage (null: not part of its type). */
  stage: StageRow | null;
  applicability: StageApplicability | null;
  progress: PracticalProgress;
}

export interface PracticalState {
  /** Every class ever requested (withdrawn ones keep their history). */
  classes: PracticalClassState[];
  overall: {
    status: OverallPracticalStatus;
    completed: number;
    total: number;
  };
}

/**
 * Practical training progress per requested class, from its bookings and
 * driving turns; the class's stage progress is kept in step with it (the
 * only writer). The application's overall status is derived, never stored.
 * Lean reads: runs inside the transaction of any booking change.
 */
@Injectable()
export class PracticalProgressService {
  constructor(
    @Inject(PRACTICAL_TRAINING_REPOSITORY)
    private readonly practical: PracticalTrainingRepository,
    @Inject(APPLICATION_STAGE_REPOSITORY)
    private readonly stages: ApplicationStageRepository,
    @Inject(LICENCE_APPLICATION_REPOSITORY)
    private readonly applications: LicenceApplicationRepository,
  ) {}

  /** Progress of requested classes in a few queries, by class row id. */
  async progressOf(
    tenantId: string,
    applicationVehicleClassIds: string[],
  ): Promise<Map<string, PracticalProgress>> {
    const rows = await this.practical.classParticipants(
      tenantId,
      applicationVehicleClassIds,
    );
    const sessions = new Map(
      (
        await this.practical.findSessions(tenantId, [
          ...new Set(rows.map((r) => r.sessionId)),
        ])
      ).map((s) => [s.id, s]),
    );
    const turns = groupBy(
      await this.practical.turnsOfParticipants(
        tenantId,
        rows.map((r) => r.id),
      ),
      (t) => t.participantId,
    );
    const byClass = groupBy(rows, (r) => r.applicationVehicleClassId);
    const cycles = new Map<string, number>();
    for (const r of await this.practical.reopenings(
      tenantId,
      applicationVehicleClassIds,
    )) {
      // Ordered by cycle: the last one is the current cycle.
      cycles.set(r.applicationVehicleClassId, r.cycle);
    }
    const booking = (r: ParticipantRow): ProgressBooking => {
      const s = sessions.get(r.sessionId)!;
      return {
        ...r,
        turns: turns.get(r.id) ?? [],
        session: {
          id: s.id,
          status: s.status,
          scheduledStartAt: s.scheduledStartAt,
          scheduledEndAt: s.scheduledEndAt,
        },
      };
    };
    return new Map(
      applicationVehicleClassIds.map((id) => [
        id,
        practicalProgress(
          (byClass.get(id) ?? []).map(booking),
          cycles.get(id) ?? 1,
        ),
      ]),
    );
  }

  async state(
    tenantId: string,
    applicationId: string,
  ): Promise<PracticalState> {
    const classes = await this.applications.listVehicleClasses(
      tenantId,
      applicationId,
    );
    const stages = (await this.stages.list(tenantId, applicationId)).filter(
      (s) => s.stageType === ApplicationStageType.PRACTICAL_TRAINING,
    );
    const progress = await this.progressOf(
      tenantId,
      classes.map((c) => c.id),
    );
    const states = classes.map((row): PracticalClassState => {
      const stage =
        stages.find((s) => s.applicationVehicleClassId === row.id) ?? null;
      return {
        class: row,
        stage,
        applicability: stage ? effectiveApplicability(stage) : null,
        progress: progress.get(row.id)!,
      };
    });
    return {
      classes: states,
      overall: overallPractical(
        states.map((s) => ({
          applicability: s.applicability,
          withdrawn: s.class.status === 'WITHDRAWN',
          progressStatus: s.progress.progressStatus,
        })),
      ),
    };
  }

  /**
   * Recomputes and stores the progress of the application's current classes
   * (caller's transaction, application locked). Withdrawn and licensed
   * classes keep what they had.
   */
  async sync(tenantId: string, applicationId: string): Promise<PracticalState> {
    const state = await this.state(tenantId, applicationId);
    for (const c of state.classes) {
      if (c.class.status !== 'ACTIVE' || !c.stage || !trains(c.applicability)) {
        continue;
      }
      await this.stages.setStageProgress(
        tenantId,
        applicationId,
        c.stage.id,
        c.progress.progressStatus,
      );
    }
    return state;
  }
}

/** School training is offered or required for the class. */
export function trains(applicability: StageApplicability | null): boolean {
  return applicability === 'REQUIRED' || applicability === 'OPTIONAL';
}
