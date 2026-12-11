import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../common/clock/clock.js';
import { businessToday } from '../../common/time/calendar-date.js';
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
import { businessTimeNow } from './domain/attempt-rules.js';
import {
  type WrittenTestProgress,
  writtenTestProgress,
} from './domain/written-test-progress.js';
import {
  type AttemptRow,
  WRITTEN_TEST_REPOSITORY,
  type WrittenTestRepository,
} from './interfaces/written-test.repository.js';

export interface WrittenTestState {
  stage: StageRow | null;
  applicability: StageApplicability | null;
  attempts: AttemptRow[];
  progress: WrittenTestProgress;
}

/**
 * An application's written-test position from its attempts, and the
 * WRITTEN_TEST stage progress kept in step (its only writer). Lean reads:
 * runs inside the transaction of any attempt change.
 */
@Injectable()
export class WrittenTestProgressService {
  constructor(
    @Inject(WRITTEN_TEST_REPOSITORY)
    private readonly tests: WrittenTestRepository,
    @Inject(APPLICATION_STAGE_REPOSITORY)
    private readonly stages: ApplicationStageRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async state(
    tenantId: string,
    applicationId: string,
  ): Promise<WrittenTestState> {
    const stage =
      (await this.stages.list(tenantId, applicationId)).find(
        (s) => s.stageType === ApplicationStageType.WRITTEN_TEST,
      ) ?? null;
    const attempts = await this.tests.listFor(tenantId, applicationId);
    const now = this.clock.now();
    return {
      stage,
      applicability: stage ? effectiveApplicability(stage) : null,
      attempts,
      progress: writtenTestProgress(
        attempts,
        businessToday(now),
        businessTimeNow(now),
      ),
    };
  }

  /**
   * Recomputes and stores the stage progress (caller's transaction), only
   * while the written test applies: an exempt or unconfirmed stage never
   * gets a progress invented from records.
   */
  async sync(
    tenantId: string,
    applicationId: string,
  ): Promise<WrittenTestState> {
    const state = await this.state(tenantId, applicationId);
    if (
      state.stage &&
      (state.applicability === 'REQUIRED' || state.applicability === 'OPTIONAL')
    ) {
      await this.stages.setProgress(
        tenantId,
        applicationId,
        ApplicationStageType.WRITTEN_TEST,
        state.progress.progressStatus,
      );
    }
    return state;
  }

  /** Whether the application has an effective written test pass. */
  async hasPass(tenantId: string, applicationId: string): Promise<boolean> {
    return (
      (await this.state(tenantId, applicationId)).progress.effectivePass !==
      null
    );
  }
}
