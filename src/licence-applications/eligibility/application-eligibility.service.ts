import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../common/clock/clock.js';
import { AppError } from '../../common/errors/app-error.js';
import type { RequestMeta } from '../../common/http/request-meta.js';
import { businessToday, toIsoDate } from '../../common/time/calendar-date.js';
import {
  ApplicationVehicleClassStatus,
  type EligibilityEvaluationPoint,
  type EligibilityOutcome,
  type EligibilityRuleType,
} from '../../generated/prisma/enums.js';
import type { PublishedConfiguration } from '../../platform/regulatory/published-configuration.js';
import { RegulatoryConfigReader } from '../../platform/regulatory/regulatory-config-reader.service.js';
import { TransactionManager } from '../../prisma/transaction-manager.js';
import { MedicalProgressService } from '../medical/medical-progress.service.js';
import { LearnerPermitProgressService } from '../learner-permits/learner-permit-progress.service.js';
import { VehicleClassCatalogService } from '../../reference-data/vehicle-classes/vehicle-class-catalog.service.js';
import { TenantAuditAction } from '../../tenant/audit/common/tenant-audit-action.js';
import type { AuthenticatedTenantUser } from '../../tenant/auth/interfaces/authenticated-tenant-user.js';
import {
  ApplicationAccess,
  applicationNotFound,
  assertStatus,
} from '../applications/application-access.service.js';
import {
  LICENCE_APPLICATION_REPOSITORY,
  type LicenceApplicationRepository,
  OPEN_STATUSES,
} from '../applications/interfaces/licence-application.repository.js';
import {
  type EligibilityFacts,
  type Evaluation,
  evaluateRule,
} from './domain/evaluators.js';
import {
  type AcknowledgementRow,
  type AcknowledgementView,
  ELIGIBILITY_ACKNOWLEDGEMENT_REPOSITORY,
  type EligibilityAcknowledgementRepository,
} from './interfaces/eligibility-acknowledgement.repository.js';

type Rule = PublishedConfiguration['eligibilityRules'][number];

export type AcknowledgementStatus = 'NONE' | 'CURRENT' | 'STALE';

export interface GuidelineReview extends Evaluation {
  rule: Rule;
  requiresAcknowledgement: boolean;
  acknowledgement: {
    status: AcknowledgementStatus;
    latest: AcknowledgementRow | null;
  };
}

export interface EligibilityReview {
  items: GuidelineReview[];
  acknowledgementsMissing: number;
}

export interface AcknowledgeInput {
  items: { ruleId: string; scopeKey: string; fingerprint: string }[];
  notes?: string | null;
}

/** The application facts a review needs. */
export interface GuidelineAt {
  ruleId: string;
  ruleType: EligibilityRuleType;
  code: string;
  title: string;
  scopeKey: string;
  outcome: EligibilityOutcome;
  referenceDate: Date | null;
  earliestDate: Date | null;
}

export interface ReviewSubject {
  id: string;
  versionId: string;
  dmtApplicationDate: Date | null;
}

/**
 * Advisory guideline reviews (Chunk 9D): the backend evaluates the pinned
 * version's rules from the case's own facts, and staff acknowledge what they
 * reviewed. An acknowledgement is current while its fingerprint matches
 * today's evaluation, so only reviews whose facts or outcome changed go
 * stale; history is never rewritten. Reviews are school registration
 * guidance, never DMT eligibility.
 */
@Injectable()
export class ApplicationEligibilityService {
  constructor(
    @Inject(ELIGIBILITY_ACKNOWLEDGEMENT_REPOSITORY)
    private readonly acknowledgements: EligibilityAcknowledgementRepository,
    @Inject(LICENCE_APPLICATION_REPOSITORY)
    private readonly applications: LicenceApplicationRepository,
    private readonly access: ApplicationAccess,
    private readonly config: RegulatoryConfigReader,
    private readonly classes: VehicleClassCatalogService,
    private readonly medical: MedicalProgressService,
    private readonly permits: LearnerPermitProgressService,
    private readonly tx: TransactionManager,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async review(
    actor: AuthenticatedTenantUser,
    id: string,
  ): Promise<EligibilityReview> {
    const application = await this.access.readable(actor, id);
    return this.reviewOf(actor.tenantId, {
      id,
      versionId: application.version.id,
      dmtApplicationDate: application.dmtApplicationDate,
    });
  }

  async history(
    actor: AuthenticatedTenantUser,
    id: string,
  ): Promise<AcknowledgementView[]> {
    await this.access.readable(actor, id);
    return this.acknowledgements.history(actor.tenantId, id);
  }

  /**
   * Records reviews of the given (rule, scope) items, all or nothing. The
   * server recomputes each result; if any differs from what the staff
   * member saw (fingerprint), nothing is recorded.
   */
  async acknowledge(
    actor: AuthenticatedTenantUser,
    id: string,
    input: AcknowledgeInput,
    meta: RequestMeta,
  ): Promise<EligibilityReview> {
    const keys = input.items.map((i) => `${i.ruleId}|${i.scopeKey}`);
    if (new Set(keys).size !== keys.length) {
      throw new AppError(
        'BAD_REQUEST',
        'DUPLICATE_ACKNOWLEDGEMENT',
        'Each guideline can be listed once',
      );
    }
    const notes = input.notes?.trim() || null;
    return this.tx.run(async () => {
      const application = await this.access.lockWritable(actor, id);
      assertStatus(application, OPEN_STATUSES);
      const subject = {
        id,
        versionId: application.applicationTypeVersionId,
        dmtApplicationDate: application.dmtApplicationDate,
      };
      const review = await this.reviewOf(actor.tenantId, subject);
      const stale: { ruleId: string; scopeKey: string; fingerprint: string }[] =
        [];
      const toRecord: GuidelineReview[] = [];
      for (const item of input.items) {
        const current = review.items.find(
          (r) => r.ruleId === item.ruleId && r.scopeKey === item.scopeKey,
        );
        if (!current) {
          throw new AppError(
            'NOT_FOUND',
            'ELIGIBILITY_RULE_NOT_FOUND',
            'This guideline does not apply to the application',
            { ruleId: item.ruleId, scopeKey: item.scopeKey },
          );
        }
        if (current.fingerprint !== item.fingerprint) {
          stale.push({
            ruleId: item.ruleId,
            scopeKey: item.scopeKey,
            fingerprint: current.fingerprint,
          });
        } else if (current.acknowledgement.status !== 'CURRENT') {
          toRecord.push(current);
        }
      }
      if (stale.length > 0) {
        throw new AppError(
          'CONFLICT',
          'ELIGIBILITY_REVIEW_STALE',
          'Some guidelines changed since they were shown; review them again',
          { stale },
        );
      }
      // Already current: nothing new to record (idempotent).
      if (toRecord.length === 0) return review;
      const classRows = await this.applications.listVehicleClasses(
        actor.tenantId,
        id,
      );
      await this.acknowledgements.createMany(
        toRecord.map((r) => ({
          tenantId: actor.tenantId,
          applicationId: id,
          eligibilityRuleId: r.ruleId,
          scopeKey: r.scopeKey,
          applicationVehicleClassId: r.vehicleClass
            ? classRows.find((c) => c.vehicleClassId === r.vehicleClass!.id)!.id
            : null,
          evaluationPoint: r.rule.evaluationPoint,
          outcome: r.outcome,
          evaluatedForDate: r.referenceDate,
          evidence: evidenceOf(r),
          fingerprint: r.fingerprint,
          notes,
          acknowledgedByTenantUserId: actor.id,
        })),
      );
      await this.access.record(actor, application.branchId, id, meta, {
        action: TenantAuditAction.LICENCE_APPLICATION_GUIDELINES_ACKNOWLEDGED,
        metadata: {
          items: toRecord.map((r) => ({
            code: r.rule.code,
            scopeKey: r.scopeKey,
            outcome: r.outcome,
          })),
          notes,
        },
      });
      return this.reviewOf(actor.tenantId, subject);
    });
  }

  /**
   * Guidelines needing a current acknowledgement before activation (caller
   * holds the application lock).
   */
  async missingAcknowledgements(
    tenantId: string,
    subject: ReviewSubject,
  ): Promise<GuidelineReview[]> {
    const review = await this.reviewOf(tenantId, subject);
    return review.items.filter(
      (r) =>
        r.requiresAcknowledgement && r.acknowledgement.status !== 'CURRENT',
    );
  }

  /**
   * The pinned version's guidelines for one evaluation point, evaluated at a
   * given (proposed) date, e.g. the written test minimum age on the exam
   * date. Advisory; nothing is stored. Lean reads (transaction-safe).
   * `onlyVehicleClassId` narrows the facts to one requested class, so
   * application-wide class rules (e.g. the learner period) are evaluated for
   * that class alone.
   */
  async guidelinesAt(
    tenantId: string,
    subject: ReviewSubject,
    point: EligibilityEvaluationPoint,
    date: Date,
    onlyVehicleClassId?: string,
  ): Promise<GuidelineAt[]> {
    const version = await this.config.publishedVersion(subject.versionId);
    if (!version) throw new Error('Pinned regulatory version missing');
    const all = await this.factsOf(tenantId, subject);
    const facts = {
      ...all,
      requestedClasses: onlyVehicleClassId
        ? all.requestedClasses.filter((c) => c.id === onlyVehicleClassId)
        : all.requestedClasses,
      eventDates: { [point]: date },
    };
    return version.eligibilityRules
      .filter((rule) => rule.evaluationPoint === point)
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .flatMap((rule) =>
        evaluateRule(
          {
            id: rule.id,
            ruleType: rule.ruleType,
            parameters: rule.parameters,
            evaluationPoint: rule.evaluationPoint,
            vehicleClasses: rule.vehicleClasses,
          },
          facts,
        ).map((e) => ({
          ruleId: rule.id,
          ruleType: rule.ruleType,
          code: rule.code,
          title: rule.title,
          scopeKey: e.scopeKey,
          outcome: e.outcome,
          referenceDate: e.referenceDate,
          earliestDate: e.earliestDate,
        })),
      );
  }

  // -- helpers --------------------------------------------------------------

  /** Lean, single-table reads only: safe inside transactions. */
  private async reviewOf(
    tenantId: string,
    subject: ReviewSubject,
  ): Promise<EligibilityReview> {
    const version = await this.config.publishedVersion(subject.versionId);
    if (!version) throw new Error('Pinned regulatory version missing');
    const facts = await this.factsOf(tenantId, subject);
    const latest = latestByScope(
      await this.acknowledgements.list(tenantId, subject.id),
    );
    const items = version.eligibilityRules
      .slice()
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .flatMap((rule) =>
        evaluateRule(
          {
            id: rule.id,
            ruleType: rule.ruleType,
            parameters: rule.parameters,
            evaluationPoint: rule.evaluationPoint,
            vehicleClasses: rule.vehicleClasses,
          },
          facts,
        ).map((evaluation): GuidelineReview => {
          const ack = latest.get(`${rule.id}|${evaluation.scopeKey}`) ?? null;
          return {
            ...evaluation,
            rule,
            requiresAcknowledgement: rule.requiresAcknowledgement,
            acknowledgement: {
              status: !ack
                ? 'NONE'
                : ack.fingerprint === evaluation.fingerprint
                  ? 'CURRENT'
                  : 'STALE',
              latest: ack,
            },
          };
        }),
      );
    return {
      items,
      acknowledgementsMissing: items.filter(
        (r) =>
          r.requiresAcknowledgement && r.acknowledgement.status !== 'CURRENT',
      ).length,
    };
  }

  private async factsOf(
    tenantId: string,
    subject: ReviewSubject,
  ): Promise<EligibilityFacts> {
    const snapshot = await this.applications.findSnapshot(tenantId, subject.id);
    if (!snapshot) throw applicationNotFound();
    const licence = await this.applications.findExistingLicence(
      tenantId,
      subject.id,
    );
    const rows = await this.applications.listVehicleClasses(
      tenantId,
      subject.id,
    );
    const catalogue = new Map(
      (await this.classes.list()).map((c) => [c.id, c]),
    );
    return {
      today: businessToday(this.clock.now()),
      dateOfBirth: snapshot.dateOfBirth,
      heightCm: snapshot.heightCm,
      existingLicence: licence
        ? {
            licenceNumber: licence.licenceNumber,
            classes: licence.classes.map((c) => ({
              code: catalogue.get(c.vehicleClassId)!.code,
              firstObtainedAt: c.firstObtainedAt,
            })),
          }
        : null,
      requestedClasses: rows
        .filter((r) => r.status !== ApplicationVehicleClassStatus.WITHDRAWN)
        .map((r) => ({
          id: r.vehicleClassId,
          code: catalogue.get(r.vehicleClassId)!.code,
        })),
      dmtApplicationDate: subject.dmtApplicationDate,
      permitEntitlements: await this.permits.eligibilityFacts(
        tenantId,
        subject.id,
      ),
      medicalCertificates: new Map(
        (await this.medical.state(tenantId, subject.id)).coverage.map((c) => [
          c.vehicleClassId,
          c.current
            ? {
                issuedDate: c.current.certificateIssuedDate,
                expiryDate: c.current.certificateExpiryDate,
              }
            : null,
        ]),
      ),
    };
  }
}

/** The newest acknowledgement per (rule, scope); rows come newest first. */
function latestByScope(
  rows: AcknowledgementRow[],
): Map<string, AcknowledgementRow> {
  const latest = new Map<string, AcknowledgementRow>();
  for (const row of rows) {
    const key = `${row.eligibilityRuleId}|${row.scopeKey}`;
    if (!latest.has(key)) latest.set(key, row);
  }
  return latest;
}

/** What the staff member saw: threshold, observed values, dates. */
function evidenceOf(review: GuidelineReview): Record<string, unknown> {
  const date = (d: Date | null) => (d ? toIsoDate(d) : null);
  return {
    ruleCode: review.rule.code,
    ruleType: review.rule.ruleType,
    expected: review.rule.parameters,
    observed: review.observed,
    referenceDate: date(review.referenceDate),
    earliestDate: date(review.earliestDate),
    vehicleClassCode: review.vehicleClass?.code ?? null,
  };
}
