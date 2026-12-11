import { Inject, Injectable } from '@nestjs/common';
import {
  ApplicationStageType,
  type ApplicationVehicleClassStatus,
  type LearnerPeriodContinuity,
  type LicenceApplicationStatus,
  type MedicalOutcome,
  type MedicalRestrictionType,
} from '../../generated/prisma/enums.js';
import { OPEN_STATUSES } from '../applications/interfaces/licence-application.repository.js';
import { ApplicationEligibilityService } from '../eligibility/application-eligibility.service.js';
import { MedicalProgressService } from '../medical/medical-progress.service.js';
import {
  APPLICATION_STAGE_REPOSITORY,
  type ApplicationStageRepository,
} from '../stages/interfaces/application-stage.repository.js';
import { effectiveApplicability } from '../stages/stage-rules.js';
import type { ClassCoverageStatus } from './domain/permit-coverage.js';
import {
  type PracticalTiming,
  practicalTiming,
} from './domain/permit-timing.js';
import type {
  PermitValidity,
  ValidityReason,
} from './domain/permit-validity.js';
import {
  type LearnerPermitState,
  LearnerPermitProgressService,
} from './learner-permit-progress.service.js';

/** The application facts readiness needs (from a read or a locked row). */
export interface ReadinessSubject {
  id: string;
  status: LicenceApplicationStatus;
  versionId: string;
  dmtApplicationDate: Date | null;
}

export type CheckOutcome = 'MET' | 'NOT_MET' | 'UNKNOWN' | 'NOT_APPLICABLE';

/** Never "eligible": at most, nothing recorded stands in the way. */
export type ReadinessStatus =
  'NO_RECORDED_BLOCKERS' | 'REVIEW_REQUIRED' | 'BLOCKED';

export interface ReadinessVerdict {
  status: ReadinessStatus;
  conditions: { code: string; severity: 'BLOCKER' | 'REVIEW' }[];
}

export interface ClassPermitReadiness {
  applicationVehicleClassId: string;
  vehicleClassCode: string;
  classStatus: ApplicationVehicleClassStatus;
  evaluatedForDate: Date;
  regulatoryVersionId: string;
  permitRequirement: 'REQUIRED' | 'NOT_REQUIRED' | 'UNRESOLVED' | 'NO_STAGE';
  coverage: ClassCoverageStatus;
  permitId: string | null;
  entitlementId: string | null;
  permitValidity: PermitValidity | 'MISSING';
  validityReasons: ValidityReason[];
  entitlementIssuedDate: Date | null;
  recognisedLearnerSinceDate: Date | null;
  continuity: LearnerPeriodContinuity | null;
  effectiveFrom: Date | null;
  effectiveExpiryDate: Date | null;
  officialRestrictions: string | null;
  medical: {
    outcome: MedicalOutcome | null;
    restrictions: MedicalRestrictionType[];
    restrictionDetailsPending: boolean;
  };
  timing: PracticalTiming;
  applicationStatus: LicenceApplicationStatus;
  applicationStatusAllowsOfficialProgression: boolean;
  checks: {
    permitValidity: CheckOutcome;
    applicationStatus: CheckOutcome;
    classStatus: CheckOutcome;
    timing: CheckOutcome;
    medical: CheckOutcome;
  };
  /** Future practical training (actual driving), Chunk 14. */
  practicalTraining: ReadinessVerdict;
  /** A future official practical test on the date, Chunk 15. */
  practicalTest: ReadinessVerdict;
}

/** What an instructor needs: authorization facts, nothing private. */
export interface MinimalClassReadiness {
  applicationVehicleClassId: string;
  vehicleClassCode: string;
  evaluatedForDate: Date;
  permitValidity: ClassPermitReadiness['permitValidity'];
  effectiveExpiryDate: Date | null;
  officialRestrictions: string | null;
  medicalRestrictions: MedicalRestrictionType[];
  practicalTraining: ReadinessVerdict;
}

/**
 * The shared, date-aware learner permit readiness contract (Chunk 13C) that
 * practical training (14) and practical tests (15) consume instead of
 * computing their own. Independent checks, each MET / NOT_MET / UNKNOWN /
 * NOT_APPLICABLE; never a full DMT eligibility decision. Lean reads (safe
 * inside transactions).
 *
 * - Training: needs a valid entitlement on the activity date (or explicit
 *   review when the permit isn't required); the waiting period and minimum
 *   age are not training blockers; draft / on-hold applications may train.
 * - Practical test: also needs an ACTIVE application and the timing rules
 *   met on the date.
 */
@Injectable()
export class LearnerPermitReadinessService {
  constructor(
    private readonly progress: LearnerPermitProgressService,
    private readonly eligibility: ApplicationEligibilityService,
    private readonly medical: MedicalProgressService,
    @Inject(APPLICATION_STAGE_REPOSITORY)
    private readonly stages: ApplicationStageRepository,
  ) {}

  /** Every class still on the application. */
  async forApplication(
    tenantId: string,
    subject: ReadinessSubject,
    date?: Date,
  ): Promise<ClassPermitReadiness[]> {
    const state = await this.progress.state(tenantId, subject.id, date);
    const result: ClassPermitReadiness[] = [];
    for (const row of state.rows) {
      result.push(
        await this.evaluate(
          tenantId,
          subject,
          state,
          row.class.applicationVehicleClassId,
        ),
      );
    }
    return result;
  }

  /** One class; null when it isn't (or no longer) on the application. */
  async forClass(
    tenantId: string,
    subject: ReadinessSubject,
    applicationVehicleClassId: string,
    date?: Date,
  ): Promise<ClassPermitReadiness | null> {
    const state = await this.progress.state(tenantId, subject.id, date);
    if (
      !state.rows.some(
        (r) => r.class.applicationVehicleClassId === applicationVehicleClassId,
      )
    ) {
      return null;
    }
    return this.evaluate(tenantId, subject, state, applicationVehicleClassId);
  }

  /** The instructor projection of `forClass`. */
  static minimal(readiness: ClassPermitReadiness): MinimalClassReadiness {
    return {
      applicationVehicleClassId: readiness.applicationVehicleClassId,
      vehicleClassCode: readiness.vehicleClassCode,
      evaluatedForDate: readiness.evaluatedForDate,
      permitValidity: readiness.permitValidity,
      effectiveExpiryDate: readiness.effectiveExpiryDate,
      officialRestrictions: readiness.officialRestrictions,
      medicalRestrictions: readiness.medical.restrictions,
      practicalTraining: readiness.practicalTraining,
    };
  }

  private async evaluate(
    tenantId: string,
    subject: ReadinessSubject,
    state: LearnerPermitState,
    applicationVehicleClassId: string,
  ): Promise<ClassPermitReadiness> {
    const row = state.rows.find(
      (r) => r.class.applicationVehicleClassId === applicationVehicleClassId,
    )!;
    const date = state.evaluatedForDate;
    const requirement = requirementOf(state);
    const guidelines = await this.eligibility.guidelinesAt(
      tenantId,
      subject,
      'PRACTICAL_TEST',
      date,
      row.class.vehicleClassId,
    );
    const timing = practicalTiming(
      guidelines.filter(
        (g) =>
          g.ruleType === 'MINIMUM_PERMIT_HOLDING_PERIOD' ||
          g.ruleType === 'MINIMUM_AGE',
      ),
      row.validity?.effectiveUntil ?? null,
    );
    const medical = await this.medicalOf(
      tenantId,
      subject.id,
      applicationVehicleClassId,
    );
    const permitValidity: ClassPermitReadiness['permitValidity'] =
      row.validity?.validity ?? 'MISSING';

    const checks: ClassPermitReadiness['checks'] = {
      permitValidity:
        requirement === 'NOT_REQUIRED' || requirement === 'NO_STAGE'
          ? 'NOT_APPLICABLE'
          : permitValidity === 'VALID' && row.coverage === 'COVERED'
            ? 'MET'
            : permitValidity === 'UNKNOWN' ||
                row.coverage === 'REVIEW_REQUIRED' ||
                requirement === 'UNRESOLVED'
              ? 'UNKNOWN'
              : 'NOT_MET',
      applicationStatus: subject.status === 'ACTIVE' ? 'MET' : 'NOT_MET',
      classStatus: row.class.status === 'ACTIVE' ? 'MET' : 'NOT_MET',
      timing:
        timing.timingRequirementsMet === true
          ? 'MET'
          : timing.timingRequirementsMet === false
            ? 'NOT_MET'
            : 'UNKNOWN',
      medical: medical.check,
    };

    const training: ReadinessVerdict['conditions'] = [];
    const block = (code: string) =>
      training.push({ code, severity: 'BLOCKER' });
    const review = (code: string) =>
      training.push({ code, severity: 'REVIEW' });
    if (!OPEN_STATUSES.includes(subject.status)) block('APPLICATION_CLOSED');
    if (row.class.status === 'COMPLETED') block('CLASS_COMPLETED');
    if (requirement === 'NOT_REQUIRED' || requirement === 'NO_STAGE') {
      review('OTHER_DRIVING_AUTHORIZATION_REQUIRED');
    } else {
      if (requirement === 'UNRESOLVED') {
        review('LEARNER_PERMIT_REQUIREMENT_UNRESOLVED');
      }
      if (row.coverage === 'REVIEW_REQUIRED') {
        review('ENTITLEMENT_RECONFIRMATION_REQUIRED');
      }
      switch (permitValidity) {
        case 'MISSING':
          block('MISSING_ENTITLEMENT');
          break;
        case 'EXPIRED':
          block('PERMIT_EXPIRED');
          break;
        case 'NOT_YET_VALID':
          block('PERMIT_NOT_YET_VALID');
          break;
        case 'INVALIDATED':
          block('PERMIT_INVALIDATED');
          break;
        case 'UNKNOWN':
          review('PERMIT_VALIDITY_UNKNOWN');
          break;
        case 'VALID':
          break;
      }
    }
    if (medical.check === 'NOT_MET') block('MEDICAL_NOT_FIT');
    if (medical.check === 'UNKNOWN') review('MEDICAL_NOT_CLEARED');

    const test: ReadinessVerdict['conditions'] = [...training];
    if (subject.status !== 'ACTIVE' && OPEN_STATUSES.includes(subject.status)) {
      test.push({ code: 'APPLICATION_NOT_ACTIVE', severity: 'BLOCKER' });
    }
    for (const code of timing.conditions) {
      test.push({
        code,
        severity:
          code === 'MINIMUM_LEARNER_PERIOD_NOT_MET' ||
          code === 'MINIMUM_AGE_NOT_MET' ||
          code === 'NO_QUALIFYING_DATE_IN_VALIDITY_WINDOW'
            ? 'BLOCKER'
            : 'REVIEW',
      });
    }

    return {
      applicationVehicleClassId,
      vehicleClassCode: row.class.code,
      classStatus: row.class.status,
      evaluatedForDate: date,
      regulatoryVersionId: subject.versionId,
      permitRequirement: requirement,
      coverage: row.coverage,
      permitId: row.permit?.id ?? null,
      entitlementId: row.entitlement?.id ?? null,
      permitValidity,
      validityReasons: row.validity?.reasons ?? [],
      entitlementIssuedDate: row.entitlement?.entitlementIssuedDate ?? null,
      recognisedLearnerSinceDate:
        row.entitlement?.recognisedLearnerSinceDate ?? null,
      continuity: row.entitlement?.continuity ?? null,
      effectiveFrom: row.validity?.effectiveFrom ?? null,
      effectiveExpiryDate: row.validity?.effectiveUntil ?? null,
      officialRestrictions: row.entitlement?.officialRestrictions ?? null,
      medical: {
        outcome: medical.outcome,
        restrictions: medical.restrictions,
        restrictionDetailsPending: medical.restrictionDetailsPending,
      },
      timing,
      applicationStatus: subject.status,
      applicationStatusAllowsOfficialProgression: subject.status === 'ACTIVE',
      checks,
      practicalTraining: verdict(training),
      practicalTest: verdict(test),
    };
  }

  private async medicalOf(
    tenantId: string,
    applicationId: string,
    applicationVehicleClassId: string,
  ): Promise<{
    check: CheckOutcome;
    outcome: MedicalOutcome | null;
    restrictions: MedicalRestrictionType[];
    restrictionDetailsPending: boolean;
  }> {
    const stage = (await this.stages.list(tenantId, applicationId)).find(
      (s) => s.stageType === ApplicationStageType.MEDICAL_ASSESSMENT,
    );
    const state = await this.medical.state(tenantId, applicationId);
    const coverage = state.coverage.find(
      (c) => c.applicationVehicleClassId === applicationVehicleClassId,
    );
    const current = coverage?.current ?? null;
    const restrictions = [
      ...new Set((current?.restrictions ?? []).map((r) => r.restrictionType)),
    ];
    const pending = current?.restrictionDetailsPending ?? false;
    let check: CheckOutcome;
    if (!stage || effectiveApplicability(stage) === 'EXEMPT') {
      check = 'NOT_APPLICABLE';
    } else if (!current || coverage?.conflict || pending) check = 'UNKNOWN';
    else if (
      current.outcome === 'FIT' ||
      current.outcome === 'FIT_WITH_RESTRICTIONS'
    ) {
      check = 'MET';
    } else if (current.outcome === 'NOT_FIT') check = 'NOT_MET';
    else check = 'UNKNOWN';
    return {
      check,
      outcome: current?.outcome ?? null,
      restrictions,
      restrictionDetailsPending: pending,
    };
  }
}

function requirementOf(
  state: LearnerPermitState,
): ClassPermitReadiness['permitRequirement'] {
  if (!state.stage) return 'NO_STAGE';
  const applicability = effectiveApplicability(state.stage);
  if (applicability === 'EXEMPT') return 'NOT_REQUIRED';
  if (applicability === 'CONDITIONAL') return 'UNRESOLVED';
  return 'REQUIRED';
}

function verdict(conditions: ReadinessVerdict['conditions']): ReadinessVerdict {
  return {
    status: conditions.some((c) => c.severity === 'BLOCKER')
      ? 'BLOCKED'
      : conditions.length > 0
        ? 'REVIEW_REQUIRED'
        : 'NO_RECORDED_BLOCKERS',
    conditions,
  };
}
