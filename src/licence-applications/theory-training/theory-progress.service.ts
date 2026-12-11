import { Inject, Injectable } from '@nestjs/common';
import {
  ApplicationStageType,
  type StageApplicability,
} from '../../generated/prisma/enums.js';
import {
  APPLICATION_STAGE_REPOSITORY,
  type ApplicationStageRepository,
  type StageRow,
} from '../stages/interfaces/application-stage.repository.js';
import { effectiveApplicability } from '../stages/stage-rules.js';
import {
  type ProgressBooking,
  type TheoryProgress,
  theoryProgress,
} from './domain/theory-progress.js';
import {
  type ParticipantRow,
  type SessionRow,
  THEORY_TRAINING_REPOSITORY,
  type TheoryTrainingRepository,
} from './interfaces/theory-training.repository.js';

export interface TheoryState {
  /** The application's THEORY_TRAINING stage (null: not part of its type). */
  stage: StageRow | null;
  applicability: StageApplicability | null;
  progress: TheoryProgress;
  bookings: (ParticipantRow & { session: ProgressBooking['session'] })[];
}

/**
 * An application's theory-training position from its bookings, and the
 * THEORY_TRAINING stage progress kept in step with it (the only writer of
 * that stage's progress). Lean single-table reads: runs inside the
 * transaction of any booking change.
 */
@Injectable()
export class TheoryProgressService {
  constructor(
    @Inject(THEORY_TRAINING_REPOSITORY)
    private readonly theory: TheoryTrainingRepository,
    @Inject(APPLICATION_STAGE_REPOSITORY)
    private readonly stages: ApplicationStageRepository,
  ) {}

  /** Progress of several applications in a few queries (outside transactions). */
  async progressOf(
    tenantId: string,
    applicationIds: string[],
  ): Promise<Map<string, TheoryProgress>> {
    const rows = await this.theory.participantsOf(tenantId, applicationIds);
    const sessions = new Map(
      (
        await this.theory.findSessions(tenantId, [
          ...new Set(rows.map((r) => r.sessionId)),
        ])
      ).map((s) => [s.id, s]),
    );
    const reopenings = await this.theory.reopeningCounts(
      tenantId,
      applicationIds,
    );
    return new Map(
      applicationIds.map((id) => {
        const bookings = rows
          .filter((r) => r.applicationId === id)
          .map((r) => withSession(r, sessions.get(r.sessionId)!));
        return [id, theoryProgress(bookings, (reopenings.get(id) ?? 0) + 1)];
      }),
    );
  }

  async state(tenantId: string, applicationId: string): Promise<TheoryState> {
    const stage =
      (await this.stages.list(tenantId, applicationId)).find(
        (s) => s.stageType === ApplicationStageType.THEORY_TRAINING,
      ) ?? null;
    const rows = await this.theory.applicationParticipants(
      tenantId,
      applicationId,
    );
    const sessions = new Map(
      (
        await this.theory.findSessions(tenantId, [
          ...new Set(rows.map((r) => r.sessionId)),
        ])
      ).map((s) => [s.id, s]),
    );
    const bookings = rows.map((r) =>
      withSession(r, sessions.get(r.sessionId)!),
    );
    const cycle =
      (await this.theory.countReopenings(tenantId, applicationId)) + 1;
    return {
      stage,
      applicability: stage ? effectiveApplicability(stage) : null,
      progress: theoryProgress(bookings, cycle),
      bookings,
    };
  }

  /**
   * Recomputes and stores the stage progress (caller's transaction). Only
   * while theory training applies (required or offered): an exempt or
   * unconfirmed stage never gets a progress invented by late records.
   */
  async sync(tenantId: string, applicationId: string): Promise<TheoryState> {
    const state = await this.state(tenantId, applicationId);
    if (state.stage && isApplicable(state.applicability)) {
      await this.stages.setProgress(
        tenantId,
        applicationId,
        ApplicationStageType.THEORY_TRAINING,
        state.progress.progressStatus,
      );
    }
    return state;
  }
}

export function isApplicable(
  applicability: StageApplicability | null,
): boolean {
  return applicability === 'REQUIRED' || applicability === 'OPTIONAL';
}

function withSession(
  row: ParticipantRow,
  s: SessionRow,
): ParticipantRow & { session: ProgressBooking['session'] } {
  return {
    ...row,
    session: {
      id: s.id,
      status: s.status,
      scheduledStartAt: s.scheduledStartAt,
      scheduledEndAt: s.scheduledEndAt,
    },
  };
}
