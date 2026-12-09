import { toIsoDate } from '../../common/time/calendar-date.js';
import type {
  EligibilityReview,
  GuidelineReview,
} from './application-eligibility.service.js';
import type { AcknowledgementView } from './interfaces/eligibility-acknowledgement.repository.js';

const date = (value: Date | null) => (value ? toIsoDate(value) : null);

function toGuidelineResponse(item: GuidelineReview) {
  const { rule } = item;
  return {
    rule: {
      id: rule.id,
      code: rule.code,
      title: rule.title,
      description: rule.description,
      ruleType: rule.ruleType,
      parameters: rule.parameters,
      evaluationPoint: rule.evaluationPoint,
      regulatoryReference: rule.regulatoryReference,
    },
    scope: { key: item.scopeKey, vehicleClass: item.vehicleClass },
    outcome: item.outcome,
    observed: item.observed,
    referenceDate: date(item.referenceDate),
    /** A preview, not a DMT decision. */
    earliestDate: date(item.earliestDate),
    requiresAcknowledgement: item.requiresAcknowledgement,
    fingerprint: item.fingerprint,
    acknowledgement: {
      status: item.acknowledgement.status,
      latest: item.acknowledgement.latest
        ? {
            id: item.acknowledgement.latest.id,
            outcome: item.acknowledgement.latest.outcome,
            acknowledgedAt: item.acknowledgement.latest.acknowledgedAt,
          }
        : null,
    },
  };
}

export function toEligibilityReviewResponse(review: EligibilityReview) {
  return {
    items: review.items.map(toGuidelineResponse),
    acknowledgementsMissing: review.acknowledgementsMissing,
  };
}

export function toAcknowledgementHistoryResponse(rows: AcknowledgementView[]) {
  return {
    items: rows.map((row) => ({
      id: row.id,
      rule: row.rule,
      scopeKey: row.scopeKey,
      evaluationPoint: row.evaluationPoint,
      outcome: row.outcome,
      evaluatedForDate: date(row.evaluatedForDate),
      evidence: row.evidence,
      notes: row.notes,
      acknowledgedBy: row.acknowledgedBy,
      acknowledgedAt: row.acknowledgedAt,
    })),
  };
}
