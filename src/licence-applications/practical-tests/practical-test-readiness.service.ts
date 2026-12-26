import { Injectable } from '@nestjs/common';
import type {
  ApplicationVehicleClassStatus,
  MedicalRestrictionType,
  StageApplicability,
  StageProgressStatus,
} from '../../generated/prisma/enums.js';
import {
  type ClassPermitReadiness,
  LearnerPermitReadinessService,
  type ReadinessStatus,
  type ReadinessSubject,
} from '../learner-permits/learner-permit-readiness.service.js';
import { PracticalProgressService } from '../practical-training/practical-progress.service.js';
import { trains } from '../practical-training/practical-progress.service.js';
import { WrittenTestProgressService } from '../written-tests/written-test-progress.service.js';
import { vehicleRestrictionsOf } from './domain/practical-test-progress.js';
import type { PracticalTestWarning } from './domain/practical-test-warnings.js';
import {
  type PracticalTestClassState,
  PracticalTestProgressService,
  type PracticalTestState,
  tests,
} from './practical-test-progress.service.js';

export interface Condition {
  code: string;
  message: string;
}

/** One class on a proposed trial date. Never "eligible". */
export interface ClassTestReadiness {
  applicationVehicleClassId: string;
  vehicleClassCode: string;
  classStatus: ApplicationVehicleClassStatus;
  applicability: StageApplicability | null;
  evaluatedForDate: Date;
  status: ReadinessStatus;
  /** Hard conflicts: scheduling is refused. */
  blockers: Condition[];
  /** Staff may go ahead after acknowledging them. */
  warnings: Condition[];
  permit: {
    validity: ClassPermitReadiness['permitValidity'];
    effectiveExpiryDate: Date | null;
    earliestPracticalTestDate: Date | null;
  } | null;
  /** Shown at the trial (the DMT examiner checks them). */
  vehicleRestrictions: MedicalRestrictionType[];
  practicalTraining: {
    applies: boolean;
    progressStatus: StageProgressStatus | null;
  };
  writtenTest: 'PASSED' | 'NOT_PASSED' | 'NOT_APPLICABLE';
}

const MESSAGES: Record<string, string> = {
  PRACTICAL_TEST_NOT_APPLICABLE:
    'The practical test does not apply to this class',
  PRACTICAL_TEST_REQUIREMENT_UNRESOLVED:
    'Confirm whether the practical test applies to this class first',
  PRACTICAL_TEST_CLASS_WITHDRAWN:
    'The class was withdrawn from the application',
  PRACTICAL_TEST_ALREADY_PASSED: 'This class already passed its practical test',
  PRACTICAL_TEST_REVIEW_REQUIRED:
    'A recorded pass for this class is under review: resolve it first',
  PRACTICAL_TEST_UNRESOLVED_ATTEMPT_EXISTS:
    'This class already has an open practical test appointment',
  APPLICATION_NOT_ACTIVE: 'The application must be active for an official test',
  APPLICATION_CLOSED: 'The application is closed',
  MISSING_ENTITLEMENT:
    'No learner permit entitlement is recorded for this class',
  PERMIT_EXPIRED: 'The learner permit has expired on this date',
  PERMIT_NOT_YET_VALID: 'The learner permit is not yet valid on this date',
  PERMIT_INVALIDATED: 'The learner permit was cancelled or revoked',
  PERMIT_VALIDITY_UNKNOWN:
    'The learner permit validity could not be determined',
  MEDICAL_NOT_FIT:
    'The medical assessment found the applicant not fit for this class',
  MEDICAL_NOT_CLEARED: 'The medical assessment for this class is not cleared',
  MINIMUM_LEARNER_PERIOD_NOT_MET:
    'The learner period is not completed on this date',
  MINIMUM_AGE_NOT_MET: 'The applicant is under the minimum age on this date',
  NO_QUALIFYING_DATE_IN_VALIDITY_WINDOW:
    'No date in the permit validity satisfies the waiting period and age',
  OTHER_DRIVING_AUTHORIZATION_REQUIRED:
    'No learner permit applies: confirm the applicant may drive for the test',
  LEARNER_PERMIT_REQUIREMENT_UNRESOLVED:
    'Whether a learner permit is required is not confirmed yet',
  ENTITLEMENT_RECONFIRMATION_REQUIRED:
    'The class was added back: reconfirm its learner permit entitlement',
  PRACTICAL_TRAINING_INCOMPLETE:
    'Practical training for this class is not completed (advisory)',
  WRITTEN_TEST_NOT_PASSED: 'No written test pass is recorded',
};

export function messageOf(code: string): string {
  return MESSAGES[code] ?? code.replaceAll('_', ' ').toLowerCase();
}

/**
 * Practical test readiness of an application's classes on a proposed date
 * (Chunk 15B): the learner permit contract (permit window, waiting period,
 * minimum age, medical, application status) plus this module's own rules
 * (applicability, open appointment, existing pass). Practical training and
 * the written test only warn: the school checks before the trial. Lean reads
 * (safe inside transactions).
 */
@Injectable()
export class PracticalTestReadinessService {
  constructor(
    private readonly permits: LearnerPermitReadinessService,
    private readonly progress: PracticalTestProgressService,
    private readonly training: PracticalProgressService,
    private readonly written: WrittenTestProgressService,
  ) {}

  /** Every current (not withdrawn) class. */
  async evaluate(
    tenantId: string,
    subject: ReadinessSubject,
    date: Date,
    options: { replacingAttemptId?: string; state?: PracticalTestState } = {},
  ): Promise<ClassTestReadiness[]> {
    const state =
      options.state ?? (await this.progress.state(tenantId, subject.id));
    const permits = new Map(
      (await this.permits.forApplication(tenantId, subject, date)).map((p) => [
        p.applicationVehicleClassId,
        p,
      ]),
    );
    const training = new Map(
      (await this.training.state(tenantId, subject.id)).classes.map((c) => [
        c.class.id,
        c,
      ]),
    );
    const written = await this.written.state(tenantId, subject.id);
    const writtenTest: ClassTestReadiness['writtenTest'] =
      written.applicability === 'EXEMPT' || !written.stage
        ? 'NOT_APPLICABLE'
        : written.progress.effectivePass
          ? 'PASSED'
          : 'NOT_PASSED';
    return state.classes
      .filter((c) => c.class.status !== 'WITHDRAWN')
      .map((c) => {
        const permit = permits.get(c.class.id) ?? null;
        const t = training.get(c.class.id);
        const trainingApplies = t ? trains(t.applicability) : false;
        const result = this.classReadiness(
          c,
          permit,
          date,
          options.replacingAttemptId,
        );
        if (trainingApplies && t!.progress.progressStatus !== 'COMPLETED') {
          result.warnings.push(condition('PRACTICAL_TRAINING_INCOMPLETE'));
        }
        if (writtenTest === 'NOT_PASSED') {
          result.warnings.push(condition('WRITTEN_TEST_NOT_PASSED'));
        }
        return {
          ...result,
          status: result.blockers.length
            ? 'BLOCKED'
            : result.warnings.length
              ? 'REVIEW_REQUIRED'
              : 'NO_RECORDED_BLOCKERS',
          practicalTraining: {
            applies: trainingApplies,
            progressStatus: t?.progress.progressStatus ?? null,
          },
          writtenTest,
        };
      });
  }

  /** The schedulable warnings of the given classes, for acknowledgement. */
  static warningsOf(readiness: ClassTestReadiness[]): PracticalTestWarning[] {
    return readiness.flatMap((r) =>
      r.warnings.map((w) => ({
        code: w.code,
        applicationVehicleClassId: r.applicationVehicleClassId,
        vehicleClassCode: r.vehicleClassCode,
        message: w.message,
      })),
    );
  }

  private classReadiness(
    c: PracticalTestClassState,
    permit: ClassPermitReadiness | null,
    date: Date,
    replacingAttemptId: string | undefined,
  ): Omit<ClassTestReadiness, 'status' | 'practicalTraining' | 'writtenTest'> {
    const blockers: Condition[] = [];
    const warnings: Condition[] = [];
    if (!c.stage || c.applicability === 'EXEMPT') {
      blockers.push(condition('PRACTICAL_TEST_NOT_APPLICABLE'));
    } else if (c.applicability === 'CONDITIONAL') {
      blockers.push(condition('PRACTICAL_TEST_REQUIREMENT_UNRESOLVED'));
    } else if (!tests(c.applicability)) {
      blockers.push(condition('PRACTICAL_TEST_NOT_APPLICABLE'));
    }
    if (c.progress.effectivePass || c.class.status === 'COMPLETED') {
      blockers.push(condition('PRACTICAL_TEST_ALREADY_PASSED'));
    } else if (c.progress.passUnderReview) {
      blockers.push(condition('PRACTICAL_TEST_REVIEW_REQUIRED'));
    }
    const open = c.progress.unresolved;
    if (open && open.id !== replacingAttemptId) {
      blockers.push(condition('PRACTICAL_TEST_UNRESOLVED_ATTEMPT_EXISTS'));
    }
    for (const p of permit?.practicalTest.conditions ?? []) {
      // The class's own completion is reported above.
      if (p.code === 'CLASS_COMPLETED') continue;
      (p.severity === 'BLOCKER' ? blockers : warnings).push(condition(p.code));
    }
    return {
      applicationVehicleClassId: c.class.id,
      vehicleClassCode: c.class.code,
      classStatus: c.class.status,
      applicability: c.applicability,
      evaluatedForDate: date,
      blockers: dedupe(blockers),
      warnings: dedupe(warnings),
      permit: permit
        ? {
            validity: permit.permitValidity,
            effectiveExpiryDate: permit.effectiveExpiryDate,
            earliestPracticalTestDate: permit.timing.earliestPracticalTestDate,
          }
        : null,
      vehicleRestrictions: vehicleRestrictionsOf(
        permit?.medical.restrictions ?? [],
      ),
    };
  }
}

function condition(code: string): Condition {
  return { code, message: messageOf(code) };
}

function dedupe(list: Condition[]): Condition[] {
  const seen = new Set<string>();
  return list.filter((c) => !seen.has(c.code) && seen.add(c.code));
}
